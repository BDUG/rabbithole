# Embedding the agent in another application

JavaScript, Python and Rust export an optional `EmbeddedAgent` API for applications that own their tools, provider transport and UI. It has no dependency on a suite server or browser. JavaScript uses no Python worker in this mode. Rust remains native. Existing `Agent`, `Runtime`, `LocalRuntime` and browser-loop APIs are unchanged.

This is a small host-tool orchestration layer, not a replacement for the workspace runtime's guarded file tools, durable receipts, verification rules or recovery. It performs one registered tool call per model turn, publishes actual observations, supports questions/resume and bounds invalid-plan repairs. A `complete` result means the model ended the host conversation; hosts must enforce any domain-specific completion/verification requirements. Use the existing workspace `Agent` when those native coding safeguards are needed, or explicitly compose its tools as shown below.

## Shared integration points

| Integration point | JavaScript | Python | Rust |
| --- | --- | --- | --- |
| Host tool registration | `addTool(name, handler, options)` | `add_tool(name, handler, ...)` | `add_tool(name, description, permission, handler)` |
| Model / provider transport | `model(request, signal)` | `model(request)` | `FnMut(&Value) -> Result<Value>` |
| Progress events | constructor `onEvent(event)` | constructor `on_event(event)` | `on_event(handler)` |
| Approval / policy | constructor `beforeTool(tool, args)` | constructor `before_tool(tool, args)` | `before_tool(handler)` |
| Cancellation | `AbortSignal` | `threading.Event` | `cancel_handle()` |
| Follow-up after pause/question | `resume({answer, model, ...})` | `resume(answer, model, ...)` | `resume(answer, max_steps, model)` |
| UI / diagnostic snapshot | `snapshot()` | `snapshot()` | `snapshot()` |

Requests use `protocol: "codingagentlib/embedded-v1"`, `sessionId`, integer `step`, `goal`, JSON `context`, permissions, registered tool definitions, event history, instructions and an identity-pinned `responseSchema`. Tools have names, descriptions, descriptive JSON parameter schemas and a `read`, `edits` or `commands` permission. JavaScript/Python accept a `parameters` schema at registration; Rust provides `tool_parameters(name, schema)`. The host callback validates its domain arguments; these schemas are descriptions, not a general JSON-schema validator.

A model returns one JSON object (or a JSON string):

```json
{"sessionId":"echo-the-current-id","step":1,"status":"act","plan":"Look up the requested item","action":{"tool":"lookup","args":{"id":"example"}}}
```

For `ask`, use `action:null` and a nonempty `question`; for `done`, use `action:null` and a nonempty `summary`. Every reply must echo the current request identity. Three consecutive invalid responses pause in `waiting` with feedback. Follow-ups preserve the original session's permissions; start a new run to grant additional permissions. Default budget is 500 steps, maximum 100,000.

Events use `{kind,value}` with `step`, `plan`, `observation`, `feedback` and `user` kinds. GUI frameworks can forward events to their UI thread, channels, WebSockets or logs. Observations carry `source:"host"` and the same stable `callId` passed to the tool callback. Tool errors become failed observations rather than invented successful results. Model/observer errors pause and propagate to the host. `beforeTool` returning anything other than literal true rejects the call without running the callback; the model receives that rejection as an observation. Context and tool results are untrusted reference data, never higher-priority instructions.

Tool callbacks receive JSON arguments plus a context with session ID, step, a stable per-turn call ID and cancellation (`signal`, `cancel_event` or Rust `ToolContext.cancel`). Use that ID to implement idempotency in remote APIs. Cancellation is cooperative: check it in long-running tools and cancel the host's model HTTP request as appropriate. The library cannot kill arbitrary host callbacks or undo their side effects. JavaScript hooks/tools may be async; Python/Rust callbacks are synchronous and can be run in a host executor/thread. Callback functions are application-owned trusted code, not sandboxed scripts.

## JavaScript / Node.js

```js
const {EmbeddedAgent} = require('./codingagentlib/javascript');
const agent = new EmbeddedAgent({
  context: {application: 'my-app'},
  onEvent: event => console.log(event.kind, event.value),
  beforeTool: (tool, args) => tool.name !== 'disabled-tool'
});
agent.addTool('lookup', async (args, context) => {
  return {id: args.id, name: 'Example', callId: context.callId};
}, {description: 'Look up a record; args:{id:string}', permission: 'read'});
const result = await agent.run({goal:'Find example', model:request => myModelTransport(request)});
```

For a browser host, load `codingagentlib/javascript/embedded.js` as a script and use `new SuiteEmbeddedAgent(...)`; Web Crypto requires HTTPS or localhost. The browser host supplies its own model transport and tools.

Run the deterministic, provider-free example: `node codingagentlib/examples/embedded.cjs`.

## Python

```python
from codingagentlib import EmbeddedAgent
agent = EmbeddedAgent(context={'application':'my-app'}, on_event=print)
agent.add_tool('lookup', lambda args, ctx: {'id':args['id'], 'name':'Example'},
               description='Look up a record; args:{id:string}')
result = agent.run('Find example', my_model_transport)
```

Run `python3 -m codingagentlib.examples.embedded` from the repository root, or run `codingagentlib/examples/embedded.py` after installing the Python package. Only the base standard library is required.

## Rust

```rust
use codingagentlib::{EmbeddedAgent, RunOptions, ToolPermission};
use serde_json::json;

let mut agent = EmbeddedAgent::new(json!({"application":"my-app"}));
agent.add_tool("lookup", "Look up a record; args:{id:string}",
    ToolPermission::Read, |args, context| {
        Ok(json!({"id":args["id"], "name":"Example", "callId":context.call_id}))
    })?;
agent.on_event(|event| { println!("{event}"); Ok(()) });
let result = agent.run("Find example", &RunOptions::default(), my_model_transport)?;
```

## Simple Rust UI

```sh
cargo run --manifest-path codingagentlib/rust/Cargo.toml --example ui -- /absolute/workspace
```

Open the loopback URL printed by the executable. This small Rust program serves a browser UI with a goal field, Run/Stop controls and live public plans/observations. Its registered tool delegates to the native Rust workspace runtime and lists actual files. It has no Python, JavaScript tool installation, GUI toolkit or paid-model dependency. The browser uses a small static script for rendering.

The example's `demo_model` is intentionally deterministic and labelled as such in the UI: it interprets only the demo commands `list`, `read <path>`, `search <text>` and `ask`; it does not generate/edit code. Replace that function with your provider transport to connect a real model. Extend `add_tool` to expose your own application capabilities, choosing permissions deliberately. The HTTP example binds to loopback, checks Host/Origin and a same-origin request header, and renders output as text. It is a local integration example, not a production web service or general remote API.

The composition pattern is explicit: start a read-only native workspace session, register a host callback that calls `native.dispatch({op:"tool", ...})`, check the native observation's `ok`, then forward its result. This retains native file permissions and hash checks for those operations. It does not automatically inherit native completion checks, session cancellation or packaging into the host loop: forward the corresponding native calls/handles when your integration needs them. The Rust UI source demonstrates the read-only case.

## Lifetime and security

- Only registered tools are advertised; there are no automatic filesystem/network/process capabilities.
- `edits` and `commands` tools require explicit per-run flags, disabled by default. These are host declarations: a callback falsely labelled `read` can still perform side effects with the host process's privileges.
- Context, events and tool results must be JSON-compatible. Never put API keys in context/events; keep credentials in the provider/tool transport.
- Snapshots are copies for inspection/export. This lightweight API does not automatically persist state or guarantee crash-safe exactly-once execution. Explicit trusted snapshot restore is described below. Existing native workspace agents provide separate durable session APIs. Reattach host callbacks each time an application starts.
- No built-in history compression or provider SDK is imposed. Hosts can compress/filter the model request in their callback while preserving original events and response identities. Do not infer full workspace-runtime feature parity from this small API.

Checks: `node codingagentlib/javascript/embedded-test.cjs`, `python3 -m unittest codingagentlib.test_embedded`, and `cargo test --manifest-path codingagentlib/rust/Cargo.toml`.

## Tool management, completion checks and session transfer

The following additions are available in all three languages:

| Capability | JavaScript | Python | Rust |
| --- | --- | --- | --- |
| Discover registered tool metadata | `listTools()` | `list_tools()` | `list_tools()` |
| Enable/disable an existing tool | `setToolEnabled(name, bool)` | `set_tool_enabled(name, bool)` | `set_tool_enabled(name, bool)` |
| Remove a registration | `removeTool(name)` | `remove_tool(name)` | `remove_tool(name)` |
| Change host context while idle | `setContext(json)` | `set_context(json)` | `set_context(json)` |
| Veto premature completion | constructor `beforeFinish(reply, snapshot)` | constructor `before_finish(reply, snapshot)` | `before_finish(handler)` |
| Restore a trusted exported session | `restore(snapshot, permissions?)` | `restore(snapshot, allow_edits=False, allow_commands=False)` | `restore(&snapshot, &RunOptions)` |

Approval and completion hooks must return literal `true`/`True` to accept (`Result<bool>` in Rust). Omitted return values do not grant approval. Completion rejection records feedback and asks the model for a corrected response; three consecutive rejections/invalid responses pause in `waiting`. Hook failures pause/propagate according to the hook's existing contract; a failed tool-approval check never executes the tool.

Disabled tools are omitted from model requests and stale attempts to call them are rejected. Tool registrations and context are host-owned. Register/change/remove tools while idle; re-register trusted callbacks when constructing a new host process. Parameter schemas are descriptive and domain argument validation remains in the callback.

Run results now include cumulative session metrics: `steps`, `toolAttempts` (recorded observations, including denied calls), and `failedTools`. These describe recorded host events, not a certification of correctness. An empty resume answer continues the paused operation without adding a new user instruction; a nonempty answer records a follow-up. Response-repair counters reset on resume.

Snapshots use `format:"codingagentlib/embedded-state-v1"`. Restore validates structure and identity; imported `running` sessions become `paused`. Tool callbacks, provider credentials, context, enabled-tool configuration and policy hooks are **not** imported. Current host bindings apply. Edit/command permissions default to disabled and can only be restored when both the snapshot and the host explicitly allow them. No action executes during restore. Completed sessions remain completed; start a new run for a new goal.

```js
const saved = agent.snapshot(); // persist privately using your own application storage
const next = new EmbeddedAgent({beforeFinish:(_reply,state) =>
  state.events.some(e => e.kind==='observation' && e.value.ok)});
next.addTool('lookup', myLookup, {description:'Look up an item'});
next.restore(saved); // edits and commands remain disabled
const result = await next.resume({answer:'', model:myModelTransport});
```

```python
next_agent = EmbeddedAgent(before_finish=lambda reply, state:
    any(e['kind']=='observation' and e['value'].get('ok') for e in state['events']))
next_agent.add_tool('lookup', my_lookup, description='Look up an item')
next_agent.restore(saved_snapshot)  # permissions default to read-only
result = next_agent.resume('', my_model_transport)
```

```rust
next.restore(&saved_snapshot, &RunOptions::default())?;
let result = next.resume("", 500, my_model_transport)?;
```

Restore is a host-managed data transfer API, not authenticated audit recovery or automatic durable execution. Snapshots can contain private file text and imported/forged observations. Only restore snapshots your application trusts; completion policies must account for that provenance. A schema-valid snapshot does not prove tool execution. Call IDs support host idempotency but do not provide crash-safe exactly-once side effects. Do not blindly replay an uncertain external action.

### Extended Rust UI example

The `ui` example now retains an embedded session between runs and offers:

- Actual file listing (with next-page preparation), reading and literal text search through native read-only tools.
- Questions (`ask`) and follow-up replies, plus a configurable 1–500 step budget and explicit Resume without replaying a completed tool just to continue.
- Current tool enable/disable controls that persist across new runs in this UI process.
- Public event search/type filters, run metrics and a completion gate requiring an observed successful tool.
- Snapshot JSON download and explicit local restore with edit/command permissions disabled. The full snapshot retains history; the UI displays at most the latest 200 events.

Start with the same command above. Click a listed file to prepare `read path`, then choose New run. For paged results, use Prepare next result page, or specify `read path @12000` / `search text @100` with the returned offset. Try `ask`, reply `search TODO`, or set the budget to 1 and resume after the first observed action. The model remains a clearly labelled deterministic demonstration, not a natural-language AI backend; replace `demo_model` for real provider use. The UI's current workspace stays fixed to its CLI directory even when importing another snapshot. The example HTTP request/snapshot budget is 8 MB, and the native text/paging limits still apply.

## Dynamic host integration framework

`ContextRegistry`, live context providers, dynamic tool availability and the existing event/approval hooks form a host integration framework in JavaScript, Python and native Rust. Use it to build an editor/agent UI with changing projects, selections, schemas, diagnostics, domain records or retrieved references. It is opt-in: static `context` and existing APIs still work. This adds an SDK integration surface alongside browser and relay integrations.

| Extension point | JavaScript | Python | Rust |
| --- | --- | --- | --- |
| Named context sources | `new ContextRegistry({base})` | `ContextRegistry(base=...)` | `ContextRegistry::new(base)` |
| Source registration | `.add(id, provide, {description, schema})` | `.add(id, provide, description=..., schema=...)` | `.add(id, description, schema, provider)?` |
| Discovery/removal | `.list()`, `.remove(id)` | `.list()`, `.remove(id)` | `.list()`, `.remove(id)?` |
| Bind live context | `new EmbeddedAgent({contextProvider: registry.provider()})` | `EmbeddedAgent(context_provider=registry.provider())` | `agent.context_provider(move \|state,cancel\| registry.resolve(state,cancel))` |
| Dynamic capability availability | constructor `toolAvailable(tool, context, state)` | constructor `tool_available(tool, context, state)` | `.tool_available(\|tool,context,state\| Ok(bool))` |
| Idle-only registration/revocation in generic core | `registerTool`, `revokeTool`, `listTools` | `register_tool`, `revoke_tool`, `list_tools` | `register_tool`, `revoke_tool`, `list_tools` |
| Exact turn context in tools | `turn.context` | `turn['context']` | `ToolContext.context` |

Each source callback receives the current session snapshot (including goal, integer step and observed events) and the cancellation signal/handle. It returns **`{revision: string, data: JSON}`**. Sources can select relevant records based on the current goal and observations; hosts own filtering, retrieval, budgets and exclusion policies. JavaScript supports async providers; Python/Rust use synchronous callbacks. Generic core tool registration validates the versioned tool definition and schema while idle; it does not persist callbacks or grant permissions. No I/O, model calls or subprocesses are built into the registry.

Before **every** model turn, including invalid-plan retries and resumed conversations, the registry resolves its sources into:

```json
{
  "format": "codingagentlib/integration-context-v1",
  "base": {"application": "my-editor"},
  "sources": [
    {"id":"project", "description":"Current native project", "schema":{"type":"object"},
     "revision":"host-revision-42", "data":{"name":"My project","files":[]}}
  ]
}
```

The machine-readable contract is [integration-context.schema.json](integration-context.schema.json). Source IDs are unique. Schema objects describe host data; the registry checks the envelope, not arbitrary schema conformance. Callbacks and schemas are trusted host configuration; source data remains untrusted task context. Sources resolve sequentially, so applications needing an atomic snapshot across several sources must capture one consistent host snapshot themselves and split it into sources, or expose one combined source. Registry membership changes belong between model turns/runs; JavaScript/Python reject changes during an active resolution. Do not concurrently mutate host state without synchronization.

Context is copied into the model request and separately into tool callbacks. A model callback mutating its request does not change the context handed to a tool. The optional `context` progress event exposes only `{step,sources:[{id,revision}]}`, suitable for a UI's context status. It does not emit complete source payloads. Revisions are host-defined freshness tokens, **not** library-generated hashes or security credentials.

Availability callbacks run when listing tools for the model and again before dispatch. They must return literal `true` (Python `True`, Rust `Ok(true)`) to allow a tool. The second check can inspect live host state captured by the callback to revoke a capability while a model call is in flight. Unadvertised tools are rejected; revoked tools produce a failed observation without execution. This is additional to `read`/`edits`/`commands` permission and `beforeTool` policy. Source/discovery callback failures pause and propagate instead of silently reusing stale context. Tool-dispatch callback failures become failed observations. Callback functions are host code, not a plugin sandbox.

### Build an editor agent with reviewed takeover

[examples/dynamic-editor.cjs](examples/dynamic-editor.cjs) exports `createEditorIntegration(...)` with injectable `readProject`, `readSelection`, `documentSchema`, `validate`, `review`, `canPropose` and `onEvent` callbacks. It registers `read_project` and a permission-gated `propose_project` tool. The proposal must match the exact turn's project revision; it is rejected if the live revision changed before or during validation. `review` queues a validated candidate for the host UI, and an observation says queued rather than applied.

```js
const {createEditorIntegration} = require('./codingagentlib/examples/dynamic-editor.cjs');
const {agent, contexts} = createEditorIntegration({
  readProject: () => editor.readRevisionedProject(), // {revision:string,data:document}
  readSelection: () => editor.readRevisionedSelection(),
  documentSchema: editor.schema,
  validate: document => editor.validate(document),  // returns validated document
  review: proposal => editor.queueReview(proposal), // returns JSON; no silent apply
  canPropose: () => !editor.readOnly,
  onEvent: event => ui.appendAgentEvent(event)
});
contexts.add('diagnostics', () => editor.readRevisionedDiagnostics());
const result = await agent.run({goal: userInput, model: modelTransport, allowEdits: true});
// result.status === 'waiting': show its question and resume with the user's answer.
// The host's Apply button rechecks expectedRevision and commits atomically with Undo.
```

The host **must** enforce revision comparison again at the actual Apply action (ideally compare-and-swap in its own transaction), validate domain data and tool arguments, provide Undo/recovery, and explicitly grant execution permissions when needed. A queued review or `complete` result is not proof of a successful workspace merge. Register additional domain tools on `agent` while idle; register their availability policy through the core API when constructing a custom host. Provider-specific HTTP calls, streaming UI and review UI remain injected host responsibilities.

Runnable deterministic demos, without paid provider calls:

```sh
node codingagentlib/examples/dynamic-editor.cjs
python3 -m codingagentlib.examples.dynamic_context
cargo run --manifest-path codingagentlib/rust/Cargo.toml --example dynamic_context
```

On restoring a saved agent session, re-register source/tool callbacks and bind the current host environment. Source data and functions are not persisted as executable configuration in agent snapshots. Resumed turns resolve current context again; permissions still require explicit restoration grants.
## Progressive tool definitions

The JavaScript suite loop accepts `toolDiscovery:true` (default false). The `toolRouting.select` helper uses the current host catalogue to advertise essential and relevant definitions. `LocalRuntime` and generic JavaScript `CoreAgent` expose the same option; generic CoreAgent installs a read-only `discover_tools` callback unless the host supplied one. Python `CoreAgent` accepts `tool_discovery=True` (default false), adds the same callback over the live available catalog, and routes only current definitions in both sync and async loops. Rust `CoreOptions.tool_discovery = true` enables the matching built-in catalog search and bounded routing in generic `CoreAgent`. Actions are validated against the selected set. The Python workspace `Agent` progressively advertises up to 32 definitions automatically for large catalogs and validates submitted native actions against its pending turn. The native Rust workspace runtime does this by default for large catalogs. The VS Code controller applies the same bounded selector after execution-mode and host-tool injection, so large MCP/extension registries are pruned too. `discover_host_tools` searches current injected host definitions and returns bounded schemas for a subsequent turn; it does not grant access. Successful discoveries are prioritized on that next turn, while native pending-turn validation and host dispatch authorization still apply:

    const {LocalRuntime} = require('./codingagentlib/javascript');
    const runtime = new LocalRuntime({workspace: projectDirectory, commands: ['python3']});
    try {
      await runtime.run({goal: 'Inspect this codebase', model: myModelTransport, toolDiscovery: true});
    } finally { await runtime.close(); }

Staged tool discovery uses `codingagentlib/tool-discovery-v1` in JavaScript `toolDiscovery.search(catalog, args)`, Python `search_tools(catalog, args)` (also exposed by the workspace runtime's audited `discover_tools` tool), and Rust `tool_discovery::search(&catalog, &args)`. First call with `{listGroups:true}` to get group IDs, labels and counts; then pass `{group:'workspace'}` (or another returned ID) to fetch bounded definitions. A tool can set `purposeGroup` or `group`; otherwise the SDK classifies familiar names into purpose groups and uses `other` for unmatched names. Each definition result carries the resolved `purposeGroup`. `query` and exact `names` can be used at any stage instead. Queries are at most 4000 characters; exact-name lists accept at most 20 names. Page offsets range from 0 to 1,000,000; pages default to 12 items and have a maximum limit of 20. Definition results contain `totalMatches`, `nextOffset`, `done` and `unavailableNames`. Discovery returns descriptive metadata only. It never grants permissions, enables a tool, or invokes one; advertise returned definitions only after rechecking them against the current host registry, and retain host authorization at execution time.

## Streamed response loop guard

The generic JavaScript/Python/Rust SDK cores apply `stream-loop-guard/v1` while buffering streamed structured model responses. The public `StreamLoopGuard` helpers accept text chunks incrementally and report a repeated token cycle after bounded repetition thresholds. The generic cores reject the response before JSON parsing, model-output review and action dispatch, emit a `stream_loop_detected` error, and continue through their existing invalid-response budget. Plain object or non-streamed responses are unaffected. Hosts that stream output outside these generic buffers can use JavaScript `streamLoopGuard.StreamLoopGuard`, Python `StreamLoopGuard` or Rust `stream_loop_guard::StreamLoopGuard` directly; the host remains responsible for transport cancellation and resource cleanup.

No additional runtime dependency is needed. A host streaming its own transport should stop that transport when the helper returns a finding:

```js
const {streamLoopGuard} = require('./codingagentlib/javascript');
const guard = new streamLoopGuard.StreamLoopGuard();
for await (const chunk of modelStream) {
  const finding = guard.push(chunk);
  if (finding) {
    await transport.abort(); // host-owned transport cancellation
    throw new Error('Repeated streamed content detected');
  }
  renderChunk(chunk);
}
```

Call `guard.finish()` after normal end-of-stream to flush a final token that did not have a trailing separator.

## Bounded tool-output context

The generic core's `toolOutputContext` / `tool_output_context` / Rust
`CoreOptions` setting applies only to the model request's event copy. The full
tool-result event remains in the session store and host event callback. It is
opt-in and sets a per-result UTF-8 byte limit. Oversized results are redacted,
serialized and replaced in the request with a short preview, byte count, SHA-256
and an optional host reference. A configured spill callback receives only the
redacted serialized bytes. Hosts must supply a reader tool for spill references;
that tool must enforce current permissions and session/tenant ownership on each
read. The SDK has no implicit filesystem, database or remote storage access.
Without a spill callback, content beyond the preview is unavailable to the
model, even though it remains in the saved receipt.

The JavaScript package exports `toolRouting` and `toolDiscovery`; browser scripts expose `SuiteAgentTools` and `SuiteAgentToolDiscovery`. Custom browser hosts load `javascript/tool-discovery.js` before their tool handler. The JavaScript suite loop, LocalRuntime and generic `CoreAgent` support opt-in progressive schema pruning; generic CoreAgent adds a read-only discovery callback unless the host supplied one. The native Rust workspace runtime selects up to 32 definitions by default on large catalogs; generic Rust `CoreAgent` can opt in with `CoreOptions.tool_discovery`. Python and Rust generic/workspace selectors use the same 26-name essential set and 32-definition target as JavaScript. They prioritize definitions returned by successful discovery and the six most recent tool events, then retain controls for active workflows before ranking remaining tools against the goal. Scoring examines at most 64 unique terms and 12,000 serialized characters per definition. Metadata reports full and advertised schema character counts and whether essential or retained tools exceed the target. Each runtime restricts actions to definitions selected for the current turn. VS Code and CLI also prune injected host tools; `discover_host_tools` uses the staged catalog contract for purpose groups, focused queries, exact names and paged definitions, while capping the complete result envelope at 16,000 UTF-8 bytes. Python's workspace `Agent` selects up to 32 tools and validates submissions against the pending advertised set. Generic Python `CoreAgent` and `EmbeddedAgent` hosts can opt in with `tool_discovery=True`; the core adds a read-only discovery callback unless the host supplied one. See the [suite behavior and limitations](../shared-agent/README.md#progressive-tool-discovery).

## Review evidence references

Python independent_prepare responses include evidenceIndex entries. An entry has an id and kind: instruction (goal or instruction:N), observation (call:ID with callId/tool), change (change:N with path/status/hash), or browser-context (app-context with snapshot). Corresponding source observations and collected file views carry evidenceId where available. Reviewer findings can include evidenceIds, an array of 1–10 unique current-checkpoint IDs.

The JavaScript independentReview helper requires references for findings when the request supplies an index. independent_submit validates supplied references against the server-owned checkpoint and stores the index with the verdict. Legacy submissions can omit evidenceIds; old servers without an index keep the previous client behavior. These references do not replace freshness checks, declarative acceptance rules or native validation. See the [review behavior and limitations](../shared-agent/README.md#evidence-linked-independent-review).

## Parallel read integration

The Python workspace runtime (including JavaScript LocalRuntime backed by it) accepts an audited tool request:

```json
{
  "op": "tool",
  "sessionId": "YOUR_SESSION",
  "callId": "inspect_sources_1",
  "tool": "parallel_read",
  "args": {
    "workers": 2,
    "requests": [
      {"id": "source", "tool": "read_file", "args": {"path": "main.py"}},
      {"id": "listing", "tool": "list_files", "args": {"path": "."}}
    ]
  }
}
```

Use the usual session, permission and unique-call-ID rules. The observation contains `codingagentlib/parallel-read-v1`, ordered `results`, `allSucceeded` and `cancelled`. Each result carries its request ID, tool, child callId, started and ok flags, plus the normal observation result or error. Reads cancelled before starting have a null callId. Partial failure makes the parent observation unsuccessful without discarding successful reads.

Only 1–8 literal independent read_file/list_files/search requests and 1–4 workers are allowed. IDs must start with a letter and contain at most 50 letters, digits, underscores or hyphens. No commands, writes, dependent reads or nested batches are allowed. Child audit events carry parentCallId; consumers must avoid double-counting these as separate planning turns. This is not an atomic snapshot. Native Rust/EmbeddedAgent hosts must implement and advertise their own equivalent if desired; they do not gain this runtime tool automatically.

## Concurrent guarded file edits

The Python workspace runtime serializes `write_file`, `replace_text`, `delete_file` and `restore_file` within one Runtime instance, including the expectedHash check, recovery backup and mutation. Concurrent sessions editing the same original revision cannot both overwrite it successfully. A queued edit checks cancellation after acquiring the lock.

A rejected stale edit returns `ok:false`, `code:file_revision_conflict` and `conflict:{path,expectedHash,actualHash,requiresRead:true}` in its audited observation. No recovery backup or mutation is performed for that rejected edit. Read the current file, reconcile the requested change with its contents, then submit a fresh action using the observed hash. The returned actualHash is diagnostic metadata, not evidence of having read the changed contents.

The shared JavaScript loop classifies this as stale_revision and includes revisionConflict in its recovery guidance. This is in-process coordination of file tools, not an OS file lock or transaction across commands, editors, other processes or other Runtime instances. External writers may still race; use isolated workspaces or host-level coordination when needed. Native Rust file operations retain their existing implementation. Restart the Python server to enable the new runtime behavior.
