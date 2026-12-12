# Portable SDK v1

The SDK separates **generic orchestration** from **coding execution**. Its generic
core has no workspace, shell, provider or UI requirement. Registering a tool is a
host trust decision: a `read` label does not sandbox its callback. Coding adapters
retain the established guarded file edits, hashes, recovery, command allowlists,
source-bound verification and change inspection. Neither layer is an OS sandbox.

## Stable contracts and generation

`protocol.json` → `sdk` is the canonical source of the versioned `ModelRequest`,
`ModelResponse`, `ToolDefinition`, `ToolResult`, `AgentEvent` and `AgentError`
contracts. `codingagentlib/sdk-v1` versions requests, responses, results, events
and errors together. Tool contract version is `1`; omitted versions mean `1`.
Legacy coding and embedded wire formats keep their previous version identifiers.

```sh
python3 codingagentlib/scripts/generate_contracts.py
python3 codingagentlib/scripts/generate_contracts.py --check
```

The generator produces TypeScript types, Python TypedDicts (Python 3.10+), Rust
Serde types and schema data used by each language's validators. Protocol data is
compiled into modules; the core does not read a schema file during a run.
`spec.js` retains the SDK contracts when regenerating the legacy artifact.

Tool parameters support a bounded JSON Schema subset: `type`, `properties`,
`required`, boolean `additionalProperties`, `items`, item/string/numeric bounds,
`enum`, `const`, `anyOf`, and descriptive `title`, `description`, `default`.
Unsupported keywords fail preflight instead of being ignored. References, regex
evaluation and remote schemas are not supported. Integers are limited to the
JSON/JavaScript safe integer range. Request and response identity is validated
before dispatch; `ask` and `done` require `action: null` and a question/summary.

## Create a generic agent

```js
const {createAgent} = require('./javascript');
const agent = createAgent({
  model: async request => myModel(request),
  tools: [{
    name: 'lookup', version: 1, description: 'Read a host record', permission: 'read',
    parameters: {type:'object', required:['id'], properties:{id:{type:'string'}}, additionalProperties:false},
    execute: (args, context) => hostLookup(args.id, context.signal)
  }],
  contextProviders: [(state, signal) => currentHostContext()],
  policy: {
    authorize: (action, state) => approveHostAction(action),
    complete: (response, state) => sufficientObservedEvidence(state)
  },
  onEvent: event => renderPublicEvent(event)
});
const diagnostics = agent.preflight();
const result = await agent.run('Find the record');
```

Python exports `create_agent(model=..., tools=..., context_providers=..., policy=...,
session_store=..., on_event=...)`. Call `agent.run(goal)` and
`agent.resume(session_id, answer=...)`. Python callbacks are synchronous and receive
a `threading.Event` for cooperative cancellation. JavaScript callbacks may be async
and receive an AbortSignal. Rust exports `create_agent(CoreOptions)`, `CoreTool`,
`SessionStore` and a cloneable cancellation handle. Its `policy` callback receives
the phase (`preflight`, `authorize`, `complete`), payload and state.

`available(context, state)` can hide/revoke a tool each turn and immediately before
execution. Live context is refreshed before every model call. Event callbacks
receive public lifecycle records, not private model reasoning. Call IDs are unique
within a session; a duplicate is denied without invoking the handler.

Preflight checks model/hook/store interfaces, tenant, tool names and versions,
schemas, required capabilities and positive budgets. Optional provider adapters
validate endpoint/model/transport configuration at construction. Use the host
`policy.preflight` hook for service authentication or workspace-specific checks;
configuration checks do not establish live provider authorization.

### Profile-selected session storage

Portable Agent Profiles can select `worktreeManagement.backend` as `inherit`,
`local` or `database`. The generic JavaScript, Python and Rust SDKs resolve that
preference against adapters supplied by the host. `inherit` keeps the existing
`sessionStore`/`session_store` choice. An explicit `local` or `database`
selection fails at construction if the matching adapter is missing or does not
implement acquire, release, load and save. Profiles contain no endpoint, tenant,
workspace ID or credential; the host configures the adapter and owns its
connection policy. This selects portable SDK session persistence. Hosts that
also manage Git task worktrees can use the same validated preference for their
task file/runtime mirror. Git worktree directories, refs, index data and commits
remain local.

For JavaScript, the host passes an existing adapter in `sessionStores`:

```javascript
const profile = {
  format: 'rabbithole-agent-profile/v1',
  worktreeManagement: {backend: 'local'}
};
const agent = createAgent({model, profile, sessionStores: {local: localStore, database: databaseStore}});
```

Python uses `session_stores`:

```python
profile = {'format': 'rabbithole-agent-profile/v1',
           'worktreeManagement': {'backend': 'database'}}
agent = create_agent(model=model, profile=profile,
                     session_stores={'database': database_store})
```

Rust configures `CoreOptions.profile` and `CoreOptions.session_stores`:

```rust
use std::sync::Arc;

let mut options = CoreOptions::new(model);
options.profile = Some(serde_json::json!({
    "format": "rabbithole-agent-profile/v1",
    "worktreeManagement": {"backend": "database"}
}));
options.session_stores.insert("database".into(), Arc::new(database_store));
let agent = create_agent(options)?;
```

The portable SDK packages include their profile-selection helpers; no additional
runtime dependency is needed. The RabbitHole headless Node CLI also reads this
field from `--profile PATH` for Multiplexer task and factory runs. It resolves
`database` through the CLI's separately configured Shared Database and reports
conflicts as task failures/pauses. That CLI integration does not make Git
worktrees portable or configure Python/Rust hosts; those hosts supply their own
adapters.

Optional `toolBudgets` (JavaScript), `tool_budgets` (Python) or
`CoreOptions.tool_budgets` (Rust) adds soft per-tool and total call limits plus
opt-in exact-repeat refusal. Its shared JSON shape is
`{perTool: {tool_name: limit}, total: limit, refuseRepeats: [tool_name]}`;
omit fields that are not needed. Tool names are the names exposed to the model,
including any MCP server prefix. Each limit counts calls that reached dispatch;
the existing `budgets.toolCalls` remains the hard session ceiling. A soft-limit
or repeat refusal returns a failed `ToolResult` receipt and lets the model
continue. Repeat refusal is opt-in per tool and only remembers successful calls
with the same JSON arguments; a failed call can be retried. These counters and
successful-call records persist with the session, including across compaction.

```js
const agent = createAgent({
  model,
  tools,
  toolBudgets: {
    perTool: {web_search: 3},
    total: 20,
    refuseRepeats: ['web_search'],
  },
});
```

The Python option is `tool_budgets={...}` with the same keys; Rust callers set
`CoreOptions.tool_budgets` to the equivalent JSON value.

## Guardrails

`createAgent` / `create_agent` and Rust `CoreOptions` accept host-defined,
phase-scoped guardrails. Phases are `input`, `model_output`, `tool_call`,
`tool_result` and `completion`. A check receives a defensive, secret-redacted
`value` and session `state`; return `true` or `{action:'allow'}` to continue.
Return `{action:'deny', reason}` to deny. A callback error, missing result or
unrecognized decision fails closed. Guardrails can only restrict; normal tool
permissions, command allowlists, approvals, verification and OS isolation still
apply. Denials are recorded as `guardrail_denied` events. A denied tool call
becomes a failed receipt; a denied tool result is withheld from later model
context. Input denials pause before inference, and repeated model-output or
completion denials stop for explicit follow-up.

All three SDKs include destructive-command checks for common root wipes,
filesystem formatting, raw disk writes, fork bombs, force pushes, hard resets and
recursive world-writable root permissions. Provider-bound model requests and
model-response audit payloads redact common API tokens, bearer values, private
key blocks, and values stored under credential-like field names such as `apiKey`,
`accessToken`, `password` and `authorization`. This is a bounded pattern check,
not a general secret detector. Force-with-lease pushes are blocked with other
force-push forms. A denied tool call produces a `guardrail_denied` receipt; a
denied tool result is withheld from subsequent model context.
Session stores and host event callbacks may still contain original user input,
tool arguments and tool results; protect those stores as workspace data. The
VS Code extension applies the same command rules and redacts provider traffic
and user-visible notifications.

```js
const agent = createAgent({
  model,
  tools,
  guardrails: [{
    id: 'deny-delete-tool',
    phases: ['tool_call'],
    check: ({value}) => value.tool === 'delete_file'
      ? {action: 'deny', reason: 'Deletion requires a separate reviewed workflow.'}
      : true
  }]
});
```

Python uses the same `guardrails=[{'id', 'phases', 'check'}]` option; Rust
provides `Guardrail::new(id, phases, callback)` and
`GuardrailDecision::{allow, deny}`. Guardrails are host code. Never load a
workspace-provided callback or workflow as executable policy.

## Lifecycle, storage and uncertainty

| State | Behavior |
|---|---|
| running | A leased session has one owner. The model sees current context and public history. |
| waiting | The model asked a question or exhausted three response/completion repairs. Resume explicitly. |
| paused | Cancellation, resource exhaustion, an exception or an uncertain action stopped progress. |
| complete | The completion policy accepted the answer. Further work starts a new run. |

`sessionStore` implements `acquire`, `release`, `load`, and revision-checked `save`.
Each operation receives the host-selected tenant and session ID. A tenant name is
a storage namespace, not authentication: the embedding service must derive it
from the authenticated caller. Default stores are private in-memory instances.
Pass a shared store to coordinate concurrent agents. Events and snapshots are
defensive copies. A lease covers the entire run/resume slice; conflicting owners
and revision conflicts fail rather than overwriting another session.

Before a tool starts, its call identity and arguments are persisted as `pending`.
Its result is recorded before that marker is cleared. A storage/observer failure
or a host exception marked `uncertain` leaves the marker in place. Rust exposes
`core::UncertainToolCall`; JS/Python exceptions may carry `uncertain: true`.
On restore, a pending call pauses with `uncertain_tool_call`: **no automatic retry**.
The host must inspect the external system and submit a matching `ToolResult` to
`resolvePending` / `resolve_pending`. Failed calls never imply rollback of effects.

Ordinary callback exceptions become failed tool results. Model and provider
exceptions pause and propagate. Cancellation is checked before dispatch and around
callbacks. It is cooperative: arbitrary blocking host code cannot be forcibly
interrupted by the generic core. Coding runtimes retain their process cancellation.

Resume does not increase stored permissions; write/command permissions must be
explicitly supplied again and are intersected with the previous session. Budgets
are lifetime session limits: `modelCalls`, `toolCalls`, `elapsedMs`, `sessionBytes`
and `responseBytes`. Active elapsed time accumulates across run/resume slices;
time spent waiting between slices is excluded. A host can use another configured
agent with larger limits to resume an exhausted session. Tool result storage can
fail after an effect; the pending marker then requires host reconciliation.

Optional stores are `DirectorySessionStore` (Node) and `SQLiteSessionStore`
(Python). Their private directories/files use 0700/0600 on POSIX; insecure existing
paths are rejected. They provide persisted leases and revisions across normal
process restarts. A crashed owner's persisted lease is intentionally not stolen:
an administrator must first confirm the owner stopped and reconcile pending work
before removing the stale lock/lease. Atomic writes/transactions do not promise
power-loss durability on every filesystem. Stores are not encryption or access
control against other processes running as the same OS user. Rust hosts inject
their durable store through the same `SessionStore` contract.

## Wisper conversation archives

`codingagentlib/wisper.schema.json` defines the portable v1 envelope, and
`codingagentlib/wisper-v2.schema.json` defines v2. V1 remains unchanged. V2 can carry
an opaque workspace ID, up to 100 task records, up to 100 snapshot references,
and a branch point linked to its parent conversation. Snapshot references retain
only an ID and bounded integrity metadata; they never embed workspace paths or
file bytes. Task records are workspace-scoped snapshots, not commands.

JavaScript exports `wisper.validate`, `wisper.fromLegacy`, `wisper.toTranscript`,
`wisper.fromSession` and `wisper.branchArchive`; Python exports the matching
`validate`, `from_legacy`, `to_transcript`, `from_session` and `branch_archive`
functions; Rust exports `wisper::validate`, `wisper::from_legacy`,
`wisper::to_transcript`, `wisper::from_session` and `wisper::branch_archive`.
The Python package root also exports `WISPER_FORMAT_V2` and
`branch_wisper_conversation` alongside its existing v1 aliases.
Session projection preserves native event kind/value payloads, call IDs,
sequence and available timestamps. Hosts can supply workspace/task metadata or
project branch snapshot metadata already present on a saved session. The VS Code
Multiplexer lets an LLM propose a task through `task_board_draft`; the workspace
board stores that proposal as a draft, and a human must choose whether to queue
or run it. Exported task records and imported drafts remain inert.

A Wisper archive is reference data, not a restorable session: it cannot restore
permissions, pending calls, leases, or tool execution. Projected native events
may contain workspace data returned by tools; review them before sharing outside
the host. Legacy suite chat archives are migrated by `fromLegacy` /
`from_legacy`.

`branchArchive` / `branch_archive` copies a conversation into a new v2 archive,
records the source conversation and final message sequence, and requires a
snapshot reference for the child state. It copies snapshot metadata only; the
host retains and restores the actual snapshot.

JavaScript example with a workspace task snapshot and a child branch:

```js
const archive = wisper.archiveFromMessages({
  conversationId: 'conversation-1',
  app: 'codeiX',
  workspace: { id: 'workspace:2b4d1f6c' },
  messages: [{ id: 'message-1', role: 'user', text: 'Inspect the parser.' }],
  tasks: [{ id: 'task-1', title: 'Inspect parser', goal: 'Review parser error handling', status: 'draft' }],
});
const branch = wisper.branchArchive(archive, {
  conversationId: 'conversation-2',
  snapshot: { id: 'snap-2026-01', kind: 'workspace', fileCount: 12 },
});
```

The child keeps the transcript and task snapshot, points to its parent, and
stores only the supplied snapshot reference. The host retains the snapshot
contents.

Session exporters add `agent.completion/v1` interactions to assistant completion
messages. The record distinguishes model-reported verification strings from
runtime evidence and acceptance results. Public `reflection` fields are exported
as `agent.reflection/v1`. These interactions are display metadata and do not
restore or certify an agent session.

The JavaScript coding loop records observation-derived evidence and any
configured acceptance report with its final assistant message and returned
result. Python workspace `Agent.submit` and native Rust `Agent::submit` return
additive `completion` objects; runtime evidence is produced by each workspace
runtime, and acceptance details are included where that runtime supports them.

## Optional extensions

- **Replay:** `replay(snapshot)` runs recorded model responses against recorded
  tool receipts, or explicit JS/Python mocks. It never receives the original tool
  callbacks. Session/step identities are rebound to a fresh replay session. To
  reproduce host-specific validation, supply equivalent mocks; replay is not proof
  that remote systems or original filesystem effects are reproducible.
- **Streaming:** JS async iterables and Python text iterators are completely
  buffered and bounded before JSON/identity/argument validation. Rust provides
  `buffer_stream` for the model adapter. Partial or trailing invalid JSON never
  dispatches a tool. Transports remain responsible for stream I/O cancellation.
- **MCP:** `mcpTools` / `mcp_tools` consumes a host-provided SDK transport exposing
  `request('tools/list' | 'tools/call', ...)`. `exposeMcp` / `expose_mcp` and Rust's
  `McpServer` expose registered callbacks. Explicit trust/authorization is required;
  imported tools require command permission regardless of remote annotations.
  Trust is rechecked per call. Transport failures are uncertain calls. The host's
  MCP client owns OAuth flows; Python `HttpMCPTransport` and JavaScript
  `httpMcpTransport` also support explicit HTTP headers, including host-owned
  token callbacks (synchronous in Python, synchronous or asynchronous in JS).
  They negotiate initialization, send
  `notifications/initialized`, accept JSON or Streamable HTTP event-stream replies,
  reject redirects and cap response bodies at 8 MB in their built-in HTTP client.
  An injected low-level request/fetch callback owns its own redirect and response
  handling policy. Rust hosts implement the `McpTransport` trait. Use `prefix` in
  JS/Python or `mcp_tools_prefixed` in Rust
  when importing several servers; the SDK exposes namespaced tool names but sends
  the original MCP name to the server. Optional JSON-RPC/stdio adapters handle
  local initialization; the explicit `codingagentlib.rpc` stdio service and its
  permissions are described in [the Coding Guide](CODING_GUIDE.md). MCP tool
  discovery follows cursors for up to 32 pages and defaults to a 512-tool cap;
  JS/Python accept `maxTools` / `max_tools`, and Rust exposes `mcp_tools_paged`.
  The cap can be raised to 4096. Repeated cursors, page overflow and oversized
  tool catalogs fail closed without returning a partial registry.
  JS/Python/Rust stdio clients share envelope-conformance tests, handle
  interleaved notifications, and return method-not-found for unsupported client
  requests. Malformed replies close the connection; normal RPC errors leave it
  usable. Notifications never extend reply deadlines or become tool receipts.
- **Delegation:** `delegationTool` / `delegation_tool` creates bounded read-only
  child agents with separate context, tool sets, stores and IDs. The result names
  the parent call, child session, depth, public events and child outcome. Child
  agreement is not completion evidence. Depth is limited to 1–8; cancellation and
  parent budgets still apply around the child call. Rust uses a child-options
  factory. Hosts must not label effectful callbacks as read-only.

### A2A protocol versions

The Python `A2AServer` and `A2AClient` retain the v0.3 JSON-RPC contract by
default. Set `A2AClient(..., protocol_version="1.0")` to use the v1.0
`SendMessage`, `GetTask` and `CancelTask` methods and message shape with a v1.0
peer. `agent_card_v1()` builds the corresponding Agent Card. The local suite
server keeps v0.3 at `/.well-known/agent.json` and `/api/a2a`, and serves v1.0
at `/.well-known/agent-card.json` and `/api/a2a/v1`. The v1.0 server capability
card reports `streaming: false`; task listing and push notifications are also
unsupported. New v1.0 tasks receive server-generated IDs. A supplied `taskId`
must reference an existing task, and any supplied `contextId` must match that
task. JavaScript and Rust A2A helpers remain v0.3. See I for SDK integration
guidance.

## Coding adapters, packages and compatibility

The original `Agent`, `Runtime`, `LocalRuntime`, `EmbeddedAgent`, worker protocol,
server relay and VS Code interfaces remain usable. `javascript/coding.js` and
`python/coding.py` add exclusive workspace ownership by default. Rust's coding
runtime already takes an exclusive workspace lock. Legacy Python/JS entry points
retain their prior concurrency behavior; use the optional coding adapters when
sharing a workspace. `fromEmbedded` / `from_embedded` (Rust: `EmbeddedAgent::into_core`) migrates a registered host
tool collection to the new core while leaving legacy session formats untouched.

Build independent optional package sources locally:

```sh
python3 codingagentlib/scripts/package_sdk.py --out /tmp/sdk-packages
```

The output contains separate JS/Python core, extension, provider, durable-store
and coding-adapter packages, project-memory packages, a Python tool-library package
and JS UI bindings. Model mosaic is part of the optional extensions. The core packages have
no dependency on the legacy coding runtime. Coding packages deliberately depend
on it. Rust supports the independent boundary via
`default-features = false`; the `coding` feature adds its optional execution
dependencies. Package generation and local tarball/wheel builds do not publish
to npm/PyPI. Registry names, versions, ownership and release credentials require
a separate release review; no registry upload is performed by the build script.

Call `capabilities()` before enabling an extension. JS/Python extension modules expose their own capability list; a core-only package does not advertise optional MCP/delegation helpers. Unknown required capabilities
or tool contract versions fail preflight (Rust hosts check the returned feature
list explicitly). Wire-breaking changes require a new protocol major identifier;
new optional extensions advertise a capability first. Existing session formats
are not silently migrated or granted new permissions.

## Deterministic capability ladder and checks

1. `examples/embedded.cjs` / `examples/embedded.py`: generic create/register/run.
2. `examples/dynamic-editor.cjs`: live revisioned context, schemas, host validation,
   stale-revision checks and a human review queue; proposals are not applied.
3. `examples/dynamic_context.py` / `rust/examples/dynamic_context.rs`: context parity.
4. `rust/examples/ui.rs`: read-only local host UI, sessions, follow-ups,
   cancellation and explicit snapshot import/export.
5. `examples/javascript-agent.cjs`: the coding-specific runtime using real files.

Run examples from the repository root; Python examples need `PYTHONPATH=.` unless
the library is installed. None selects or calls a paid provider automatically.

```sh
node codingagentlib/javascript/core-test.cjs
python3 -m unittest codingagentlib.test_core codingagentlib.test_sdk_packages
cargo test --locked --no-default-features --manifest-path codingagentlib/rust/Cargo.toml --test core
```

All three runners use `conformance/core-v1.json` for malformed replies, denied
tools, schemas, cancellation, duplicate call IDs, resume, completion gates and
resource limits. `conformance/tool-budgets-v1.json` exercises per-tool and total
limits, exact-repeat refusal, retry after a failed call, and invalid configuration
preflight across JavaScript, Python and Rust. Separate tests exercise stores,
stream buffering, uncertainty, MCP trust, replay, delegation and isolated package
imports. Python also runs the shared budget cases through asynchronous models and
tools and checks that every async run releases its session-store lease. All three
cores use `conformance/loop-detection-v1.json` for repeated-call, repeated-result
and alternating-call detection, nudge behavior and invalid configuration
preflight. Python additionally exercises asynchronous nudge behavior and verifies
lease cleanup. All three also use `conformance/guardrails-v1.json` to check the
five guardrail phases, fail-closed callback errors, redaction, result withholding,
destructive commands and invalid configuration. These deterministic checks do
not establish live-provider quality or remote MCP interoperability.

Optional model mosaics, portable graph memory, ontology extraction, graph
maintenance and graphical skill workflows are covered in the
[Coding Guide](CODING_GUIDE.md#optional-model-mosaic). Mosaic adapters are
available in JavaScript, Python and Rust. Graph/ontology JSON retains version 1;
new query/annotation operations do not change the frozen core protocol. The
optional JavaScript `@tlal/agent-memory` package has no filesystem dependency.
