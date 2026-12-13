# Portable SDK v1

The SDK separates **generic orchestration** from **coding execution**. Its generic
core has no workspace, shell, provider or UI requirement. Registering a tool is a
host trust decision: a `read` label does not sandbox its callback. Coding adapters
retain the established guarded file edits, hashes, recovery, command allowlists,
source-bound verification and change inspection. Neither layer is an OS sandbox.

## Desktop screenshot and input capability

JavaScript `desktopCapability.createDesktopCapability`, Python
`DesktopCapability` and Rust `desktop_capability::DesktopCapability` define a
host callback boundary for screenshot capture and click/type/key/scroll input.
Every screenshot and input action requires a literal host approval. Input
coordinates must include the `screenId` and `screenRevision` returned by a
capture; the SDK rejects actions whose screen ID or revision does not match its
most recently approved capture, both before and after the approval callback.
An approved input consumes that capture, so each next input requires a fresh
capture.
Hosts should still recheck the revision when executing because the display can
change between approval and input. Screenshot data is limited to
2 MiB (PNG, JPEG or WebP), actions to 16 KiB, and ordinary observations to
128 KiB. A driver may add a bounded plain-text `description` to a captured
frame for OCR/accessibility on text-only routes. Captures and observations are
untrusted; audit events record the action
type without copying typed text or screenshot bytes.

These modules do not include an OS driver, display discovery, session storage or
an approval UI. Hosts must bind callbacks to their own current permissions,
screen lifecycle, cancellation and OS isolation. The CLI accepts a trusted
CommonJS driver module, and VS Code offers the machine-scoped
`codingagent.desktopAdapterPath` setting. Both load the module only for trusted
Build runs and require approval for every capture and input. See the [simulated
SDK callback example](examples/desktop-capability.cjs) and [simulated CLI
adapter](examples/desktop-cli-adapter.cjs).

## Plan approval binding

`planApproval` (JavaScript), `plan_approval` (Python) and Rust
`plan_approval` bind an explicit host decision to a digest of JSON plan content,
the session ID and an existing edit/command permission ceiling. The digest uses
sorted object keys and cross-language safe integer values. A changed plan is
marked stale; Build checks require the same session and plan, and cannot widen
the captured permissions. The host must persist the record and obtain the human
decision; these helpers do not provide a UI or authorize tool calls. VS Code
session mode transitions and CLI `resume --mode build` use host adapters to
persist and verify this contract before Build actions.

## Managed prompt resolution

JavaScript `managedPrompts.resolveManagedPrompt`, Python
`resolve_managed_prompt` and Rust `managed_prompts::resolve_managed_prompt`
validate provider, prompt, version and bounded primitive variables against a
host callback. They return bounded resolved text and concrete version identity;
they do not grant the text instruction authority.

Langfuse adapters are available in all three SDKs. JavaScript
`langfusePromptAdapter.createLangfuseManagedPromptAdapter` uses host `fetch`;
Python `create_langfuse_managed_prompt_adapter` and Rust
`managed_prompts::create_langfuse_managed_prompt_adapter` build a bounded GET
request for a host HTTP callback and add no transport dependency. Python/Rust
transports must enforce the supplied timeout and 1 MiB body cap and reject
redirects. All adapters resolve an explicit numeric version or the production
label, accept text prompts or text-only chat roles, and substitute primitive
variables. Supply Langfuse credentials from host secret storage or environment;
never persist them in session snapshots. VS Code and CLI open resolved content
as a reviewable draft and do not activate it automatically.

JavaScript also exports `langsmithPromptAdapter.createLangSmithManagedPromptAdapter`
for LangSmith prompt commits. Use `owner/name` as `promptId` and a commit or tag
as `version`; omitted versions resolve `latest` to a concrete commit. The
adapter reads LangChain manifests as inert JSON and extracts only supported
`PromptTemplate`, `ChatPromptTemplate`, or the prompt component of a
`RunnableSequence`; it never deserializes model bindings. Python exposes
`create_langsmith_managed_prompt_adapter`; Rust exposes
`managed_prompts::create_langsmith_managed_prompt_adapter`. Their host-owned
HTTP callbacks must enforce timeout, size and redirect controls. Live provider
qualification remains open.

## Temporal session store

The optional JavaScript `@tlal/agent-store-temporal` package adapts Temporal
workflow `proxyActivities` to the generic `SessionStore` interface. It does not
import Temporal at runtime. The host supplies four Activities:
`acquire`, `release`, `load` and revision-checked `save`. Save requests include a
stable operation ID derived from tenant, session and expected revision; durable
Activity implementations should deduplicate retries by that ID, verify the
retry payload matches the original payload, and reject revision conflicts. The
adapter caps snapshots at 1 MiB by default (`maxSnapshotBytes` can lower that
limit). Loaded and saved snapshots must be JSON objects in JavaScript, Python
and Rust. The SDK does not select retry settings or implement storage.

```ts
import { proxyActivities, uuid4 } from '@temporalio/workflow';
import { createAgent } from '@tlal/agent-core';
import { createTemporalSessionStore } from '@tlal/agent-store-temporal';
import type { TemporalSessionActivities } from '@tlal/agent-store-temporal';
import type { ModelRequest, ModelResponse } from '@tlal/agent-core';

const persistence = proxyActivities<TemporalSessionActivities>({
  startToCloseTimeout: '30 seconds',
  // Select retry behavior to match the idempotency guarantees of your Activities.
});
const modelActivities = proxyActivities<{
  infer(request: ModelRequest): Promise<ModelResponse>;
}>({startToCloseTimeout: '2 minutes'});

export async function agentWorkflow(input: {
  goal: string; tenant: string; sessionId: string;
}) {
  const agent = createAgent({
    model: request => modelActivities.infer(request),
    tools: [],
    sessionStore: createTemporalSessionStore(persistence),
    tenant: input.tenant,
    clock: () => Date.now(),
    idFactory: uuid4,
  });
  return agent.run(input.goal, {sessionId: input.sessionId});
}
```

Temporal workflow code must remain deterministic. Route model, network, filesystem,
and other non-deterministic tool callbacks through Activities; `clock` should use
Temporal's workflow clock and deterministic `uuid4` ID factory. Supply a stable filename-safe session ID because the
workflow ID itself may not meet the SDK's session-ID format. Snapshot payloads
must fit the configured Temporal payload limits; hosts can store large payloads
externally and pass references only by implementing a compatible storage
Activity. Temporal Activities can retry after an uncertain result, so write
Activities must be idempotent. Workflow replay and retry behavior remain owned
by Temporal and its host.

Python exposes `create_temporal_session_store(activities)` for the generic
`CoreAgent.async_run`, `async_resume`, and `async_resolve_pending` paths. It
accepts async host wrappers for `acquire`, `release`, `load`, and revision-checked
`save`; the adapter imports no Temporal package. Activity request mappings carry
stable operation IDs for acquire/release/save so the host can deduplicate an
uncertain retry. Snapshots are finite JSON objects capped at 1 MiB by default.
The Python core accepts an injected deterministic `clock` and `id_factory`;
workflow code should provide `workflow.time` and `lambda: str(workflow.uuid4())`.
Model, tool, network, and filesystem callbacks still need to run through
Activities. The SDK does not provide Activity definitions, durability, retry
policy, or remote-effect cancellation guarantees.

```python
from codingagentlib import create_temporal_session_store
from codingagentlib.python.core import CoreAgent
from temporalio import workflow

store = create_temporal_session_store({
    "acquire": acquire_activity_proxy,
    "release": release_activity_proxy,
    "load": load_activity_proxy,
    "save": save_activity_proxy,
})
agent = CoreAgent(
    model=model_activity_proxy,
    session_store=store,
    tenant=tenant,
    clock=workflow.time,
    id_factory=lambda: str(workflow.uuid4()),
)
result = await agent.async_run(goal, session_id=session_id)
```

## Prefect session store

Python exposes `create_prefect_session_store(tasks)` for the generic async
`CoreAgent` session-store contract. Pass host-defined Prefect tasks for
`acquire`, `release`, `load`, and revision-checked `save`; the adapter imports
no Prefect package and awaits task results when needed. Requests carry stable
operation IDs for acquire, release, and save. Snapshots are finite JSON objects
capped at 1 MiB by default.

The host must call the store from a Prefect flow context and implement durable,
revision-checked persistence. Use the operation ID to deduplicate task retries
after uncertain commits. Prefect task persistence and retries do not provide
Temporal-style workflow replay. The host owns task retry policy, external-effect
idempotency, cancellation, and model/tool activity routing.

```python
from codingagentlib import create_prefect_session_store
from codingagentlib.python.core import CoreAgent

store = create_prefect_session_store({
    "acquire": acquire_task,
    "release": release_task,
    "load": load_task,
    "save": save_task,
})
agent = CoreAgent(model=model_callback, session_store=store, tenant=tenant)
result = await agent.async_run(goal, session_id=session_id)
```

## DBOS session store

The optional JavaScript `@tlal/agent-store-dbos` package wraps the portable
`SessionStore` callbacks in named DBOS `runStep` calls. It does not import DBOS
at runtime; the host passes the DBOS runtime and its own acquire, release, load
and revision-checked save callbacks. Snapshots are JSON-cloned and capped at
1 MiB by default. Storage callbacks must be idempotent if a step's external
effect commits before DBOS records its result. For saves, a repeated expected
revision with the same snapshot should return the already committed next
revision; conflicting payloads must fail.

```ts
import { DBOS } from '@dbos-inc/dbos-sdk';
import { createAgent } from '@tlal/agent-core';
import { createDBOSSessionStore } from '@tlal/agent-store-dbos';

export async function agentWorkflow(input: {
  goal: string; tenant: string; sessionId: string;
}) {
  let durableNow = 0;
  let modelCall = 0;
  const sessionStore = createDBOSSessionStore({
    runStep: (fn, options) => DBOS.runStep(fn, options),
    acquire: storage.acquire,
    release: storage.release,
    load: storage.load,
    save: storage.save,
  });
  const agent = createAgent({
    model: async request => {
      const response = await DBOS.runStep(
        () => modelService.infer(request),
        {name: `codingagent.model.${String(modelCall++).padStart(6, '0')}`},
      );
      durableNow = await DBOS.now();
      return response;
    },
    tools: [],
    sessionStore,
    tenant: input.tenant,
    clock: () => durableNow,
    idFactory: () => input.sessionId,
  });
  return agent.run(input.goal, {sessionId: input.sessionId});
}
```

DBOS step ordering follows workflow execution order, so keep step-producing
control flow stable across deployed workflow versions. Route model, network,
filesystem and other non-deterministic tool callbacks through `DBOS.runStep` as
well, then refresh any synchronous CoreAgent clock from `DBOS.now()` after each
such step. DBOS persistence, recovery, storage schema and retry policy remain
host-owned. The SDK does not connect to Postgres or configure DBOS.

Python exposes `create_dbos_session_store(dbos, callbacks)` for the generic
async `CoreAgent` store contract. `dbos` supplies DBOS's synchronous
`run_step(options, function, request)` entry point; callbacks are synchronous
step bodies for `acquire`, `release`, `load` and revision-checked `save`. The
adapter assigns deterministic sequential step names, bounds JSON snapshots to
1 MiB by default, and attaches stable operation IDs so host storage can
deduplicate uncertain effects. It imports no DBOS package. DBOS and its
database setup remain host-installed and host-owned; keep callback storage
operations idempotent and route model/tool effects through durable DBOS steps.

```python
from dbos import DBOS
from codingagentlib import create_dbos_session_store
from codingagentlib.python.core import CoreAgent

store = create_dbos_session_store(DBOS, {
    "acquire": acquire_session,
    "release": release_session,
    "load": load_session,
    "save": save_session,
})
agent = CoreAgent(model=model_activity, session_store=store, tenant=tenant)
result = await agent.async_run(goal, session_id=session_id)
```

## Restate session store

JavaScript exposes `restateSessionStore.createRestateSessionStore(context,
callbacks)` and the optional `@tlal/agent-store-restate` package. It wraps
`Context`/`ObjectContext.run(name, action)` as ordered journal steps and imports
no Restate dependency. Callback requests carry stable operation IDs for
acquire/release/save; host callbacks own durable storage and must deduplicate
uncertain effects. Loaded and saved snapshots are finite JSON objects capped at
1 MiB by default. Keep step-producing control flow stable across handler
versions, and route model/tool/network/filesystem effects through Restate durable
steps as well. The shared protocol is in
[`conformance/restate-session-store-v1.json`](conformance/restate-session-store-v1.json).

Python exposes `create_restate_session_store(context, callbacks)` for the
generic async `CoreAgent` store contract. It calls host-owned
`acquire`, `release`, `load` and revision-checked `save` callbacks inside named
Restate `run_typed` journal steps. Each request carries a stable operation ID;
the host callback remains responsible for idempotent storage effects after an
uncertain commit. The adapter imports no Restate package and accepts a
`Context` or `ObjectContext` supplied by the handler. Snapshots are finite JSON
objects capped at 1 MiB by default; set a lower `max_snapshot_bytes` when the
host's journal payload policy requires it.

Restate replays named steps, so keep step-producing control flow stable across
deployed handler versions. Inject deterministic clock and ID sources into the
CoreAgent, and execute model, network, filesystem and other nondeterministic
callbacks through Restate durable steps. Restate setup, storage, retry policy
and cancellation semantics remain host-owned.

```python
from codingagentlib import create_restate_session_store
from codingagentlib.python.core import CoreAgent

store = create_restate_session_store(ctx, {
    "acquire": acquire_session,
    "release": release_session,
    "load": load_session,
    "save": save_session,
})
agent = CoreAgent(model=model_activity, session_store=store, tenant=tenant,
                  clock=ctx.now, id_factory=lambda: str(ctx.uuid()))
result = await agent.async_run(goal, session_id=session_id)
```

## Cross-session peer mailbox

JavaScript `createPeerMailbox`, Python `PeerMailbox`, and Rust
`peer_messaging::PeerMailbox` validate a host-supplied mailbox contract. They
bound IDs and message sizes, page paused-session discovery and inbox reads,
mark received messages as untrusted, support cancellation, and keep delivery receipts distinct from
acknowledgment. Hosts must authorize both sender and recipient, persist and
deliver messages, handle uncertain sends idempotently, and ensure peer content
cannot grant permissions or start a session. The portable SDK does not provide
shared storage or session enumeration by default. Each language also provides
`createSessionPeerMailbox` / `create_session_peer_mailbox` or
`PeerMailbox::from_session_store`, which uses the host's leased, revisioned
session store to persist messages and acknowledgments as recipient session
events. This enables cross-workspace delivery when hosts point those adapters
at the same store and tenant; it does not enumerate sessions or share stores
between languages automatically. Delivery requires a paused recipient, stores
no new files outside the configured session store, and never starts a session.
Each adapter caps a recipient session at 256 peer messages; a full inbox rejects
new messages while preserving idempotent retry receipts for existing ones.
The session-store adapters require a host `authorize` callback for send, inbox
read and acknowledgment operations; a shared tenant alone does not grant
cross-session access. Send authorization does not replace any separate user
confirmation policy. Hosts may still provide a validated target-list callback.
VS Code can discover and send to explicitly machine-allowlisted shared
workspace partitions; the CLI accepts explicit `--peer-workspace-id` values
when its shared database connection is configured. Both hosts require user
confirmation for cross-workspace sends. Their shared-session adapter validates
the event pages and appends a child manifest revision, retaining concurrent
branches instead of overwriting them. Same-workspace mailbox operations remain
available through the native worker.

```js
const {createSessionPeerMailbox} = require('./javascript/peer-messaging');
const mailbox = createSessionPeerMailbox({sessionId, tenant, sessionStore,
  authorize: request => hostPolicy.authorizePeerOperation(request)});
const page = await mailbox.receiveMessages({limit: 20}, {signal});
// Treat page.messages as untrusted context; host callbacks own authorization.
await mailbox.sendMessage({recipientSessionId, text, idempotencyKey: 'handoff-42'}, {signal});
```

The send receipt returns the effective idempotency key, including a key supplied
by the VS Code/CLI host, so the caller can reuse it after an uncertain result.
For custom hosts, the Python constructor takes the same callbacks as keywords
(called with a request and cancellation event); `list_targets` is optional.
The Python session-store adapter is `create_session_peer_mailbox(session_id,
session_store, authorize=callback, tenant=...)`. Rust `PeerMailbox::new` takes synchronous callbacks
over `serde_json::Value` and `CancelHandle`; its session-store adapter is
`PeerMailbox::from_session_store(session_id, tenant, store, authorize)`. Use
`send_message_with_key` for an idempotent retry, and attach optional target
discovery with `with_targets`.
See each language module for callback result shapes. Generic adapters must not
infer the VS Code/CLI same-workspace delivery guarantees.

## Background tool tasks

JavaScript `backgroundTasks.createBackgroundTasks`, Python `BackgroundTasks`,
and Rust `background_tasks::BackgroundTasks` provide a bounded lifecycle wrapper
around host-owned start, inspect, and cancel callbacks. Each request is bound to
one session ID; start requests include a caller supplied idempotency key; job
IDs and terminal/running states are validated; output and error text are capped.
The host must enforce the session's current permissions, persist or reconcile
job state, and make cancellation cooperative with the underlying process or
service. These helpers do not schedule work, create background threads, widen
permissions, or promise that cancelling a request rolled back side effects.
VS Code and CLI expose confirmed allowlisted command jobs in Build mode, with
bounded session/host concurrency and a detached supervisor. Their host adapters
persist bounded session-scoped receipts across normal host restarts; crash and
cross-process concurrency recovery remain host qualification work.

```js
const {backgroundTasks} = require('./javascript');
const tasks = backgroundTasks.createBackgroundTasks({
  sessionId,
  start: (request, {signal}) => host.startBackgroundTool(request, signal),
  inspect: (request, {signal}) => host.inspectBackgroundTool(request, signal),
  cancel: (request, {signal}) => host.cancelBackgroundTool(request, signal),
});
const job = await tasks.startTask({tool: 'build', args: {}, idempotencyKey: callId});
```

## Timer-triggered session wakeups

JavaScript `sessionWakeups.createSessionWakeups`, Python `SessionWakeups`, and
Rust `session_wakeups::SessionWakeups` validate a host-owned one-shot scheduler
contract. Schedules are session-bound, idempotent and limited to one year;
claim is a separate operation so a timer event cannot directly resume a session.
The host must persist timer state, authenticate the session, claim due events
exactly once or return `uncertain`, and apply its normal run-approval policy
before resuming. Wakeups never widen saved permissions. The SDK helper does not
create timers; VS Code and CLI supply event-store adapters. VS Code restores
timers when opening a workspace worker; `sessions watch` is the foreground CLI
watcher. A due event only notifies the user, and neither host resumes the agent
automatically. Restart recovery still requires the workspace extension or CLI
watcher to open again.

```js
const {sessionWakeups} = require('./javascript');
const wakeups = sessionWakeups.createSessionWakeups({
  sessionId,
  schedule: (request, {signal}) => scheduler.schedule(request, signal),
  claim: (request, {signal}) => scheduler.claimDue(request, signal),
  cancel: (request, {signal}) => scheduler.cancel(request, signal),
});
await wakeups.scheduleWakeup({wakeupId, at: Date.now() + 60_000,
  reason: 'Check the deployment result', idempotencyKey: callId});
```

## Stable contracts and generation

`protocol.json` → `sdk` is the canonical source of the versioned `ModelRequest`,
`ModelResponse`, `ToolDefinition`, `ToolResult`, `AgentEvent` and `AgentError`
contracts. `codingagentlib/sdk-v1` versions requests, responses, results, events
and errors together. Tool contract version is `1`; omitted versions mean `1`.
Legacy coding and embedded wire formats keep their previous version identifiers.
`ToolDefinition.purposeGroup` is optional stable classification metadata used by
staged discovery; it does not affect enablement, permissions or execution.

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
const result = await agent.run('Find the record', {sessionId: 'workflow-482'});
```

Python exports `create_agent(model=..., tools=..., context_providers=..., policy=...,
session_store=..., on_event=...)`. Call `agent.run(goal, session_id='workflow-482')` and
`agent.resume(session_id, answer=...)`. Python callbacks are synchronous and receive
a `threading.Event` for cooperative cancellation. JavaScript callbacks may be async
and receive an AbortSignal. Rust exports `create_agent(CoreOptions)`, `CoreTool`,
`SessionStore` and a cloneable cancellation handle. Its `policy` callback receives
the phase (`preflight`, `authorize`, `complete`), payload and state.

New generic runs may take a caller-selected stable ID: `sessionId` in JavaScript,
`session_id` in Python and `CoreAgent::run_with_id` in Rust. Native Rust coding
hosts also expose `Agent::run_with_id`. IDs must match
`[A-Za-z0-9][A-Za-z0-9._-]{0,127}`. A durable orchestrator can bind its execution
key to that session, then resume the same ID after interruption. A durable store
is still required; an existing ID is never overwritten by a second new run.
This gives the host a stable session identity but does not implement any specific
workflow engine's retry, replay or checkpoint rules.

`available(context, state)` can hide/revoke a tool each turn and immediately before
execution. Live context is refreshed before every model call. Event callbacks
receive public lifecycle records, not private model reasoning. Call IDs are unique
within a session; a duplicate is denied without invoking the handler.

Preflight checks model/hook/store interfaces, tenant, tool names and versions,
schemas, required capabilities and positive budgets. Optional provider adapters
validate endpoint/model/transport configuration at construction. Use the host
`policy.preflight` hook for service authentication or workspace-specific checks;
configuration checks do not establish live provider authorization.

### Agent fleets, pods and Agent Trails

The optional fleet modules manage bounded concurrent pods through host-supplied
agent callbacks. JavaScript exports `agentFleet` and Python exports
`run_fleet`/`AgentTrail`; Rust exposes `agent_fleet` with the `coding` feature.
Portable `codingagentlib/agent-fleet-definition-v1` definitions validate role
and pod budgets before a host binds callbacks. Fleet orchestration does not
create provider credentials or grant callbacks additional workspace access.

Each SDK provides an opt-in Docker command adapter. It requires a digest-pinned
image, disables networking, applies container resource and execution limits,
and mounts only the selected workspace at `/workspace`. This is command
isolation for an installed Docker runtime, not a model-provider runtime.
Agent Trails record ordered lifecycle events in a versioned hash chain for
export and verification; the host chooses durable storage and retention.
See the [fleet guide](AGENT-FLEETS.md) for SDK, VS Code and CLI usage.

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

`classifyUntrustedContent` (JavaScript), `classify_untrusted_content`
(Python), and `guardrails::classify_untrusted_content` (Rust) provide bounded,
heuristic triage for common instruction-injection text. The versioned result
contains marker IDs, byte counts and a `review`/`no_match` disposition; it never
blocks content or grants authority. Treat `no_match` as no detected marker, not
as proof that content is safe. Use this alongside source labeling and the
normal permission and review gates.

`scanArtifact` / `scan_artifact` / `guardrails::scan_artifact` provide bounded
static checks for executable headers, shortcuts, Office VBA markers, RTF embedded
objects and DDE fields, active SVG or HTML content, legacy active CSS constructs,
selected PDF actions, spreadsheet formulas in CSV/TSV, YAML object-construction
tags, and XML external-entity, external-subset and include markers. XML checks ignore comments,
CDATA sections and processing instructions before checking markers. These
format-specific checks remain bounded heuristics rather than full parsers. CSS checks decode one bounded pass of hexadecimal
and single-character escapes before looking for legacy active constructs.
HTML/SVG checks normalize fullwidth ASCII and remove a small set of invisible
separators, then decode bounded ASCII percent escapes and named/numeric
character references, including bounded numeric references without a trailing
semicolon and common URL separators and attribute punctuation, before matching
active markup. Text samples honor UTF-8, UTF-16, and
UTF-32 little- or big-endian byte-order marks; BOM-less invalid UTF-8 samples
fall back to Windows-1252 decoding before marker checks. Signature-marked UTF-7
samples are decoded without guessing unmarked UTF-7. ZIP-based
files receive a bounded central-directory scan (up to 4,096 entries and 2 MiB of manifest data) for
unsafe paths, symbolic links, executable/macro/nested-container entries, and
declared expansion size. It never decompresses, extracts, or executes entries.
Unsupported, malformed, oversized, or truncated manifests return
`archive_manifest_unavailable`; the result includes an `archive` summary when
the input looks like a ZIP-based format. Extension and CLI scans run locally
and report advisory findings; a clean report is not a safety certification.

Generic SDK cores annotate successful tool receipts when common textual result
fields contain a marker or the bounded scan had to truncate. The optional
`untrustedContentScan` receipt field is included in the model-facing event
history. It informs the agent while leaving the underlying result and normal
tool policy intact. This is text triage, not a content sanitizer or execution
gate.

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

## Dynamic structured output

JavaScript `structuredOutput.generateStructuredOutput`, Python
`generate_structured_output`, and Rust
`structured_output::generate_structured_output` implement
`codingagentlib/structured-output-v1`. Supply a host model callback, a JSON
schema in the SDK's supported subset, and prompt/context data. The helper sends a
tool-free request containing the schema, parses one JSON value, and validates it
before returning. Invalid JSON or schema results receive only bounded validation
feedback, for at most five attempts. A successful result is data; the helper does
not execute it, persist it, call a provider directly or authorize actions.

Prompt, context, schema and output sizes are bounded. Prompt and context values
are secret-redacted before model use. Cancellation is checked before and after
each model callback. A final invalid result returns `status: 'invalid'` and
bounded errors so the caller can decide whether to stop or request human input.

```js
const result = await structuredOutput.generateStructuredOutput({
  prompt: 'Extract the project name and release date.',
  schema: {
    type: 'object', required: ['name', 'date'], additionalProperties: false,
    properties: {name: {type: 'string'}, date: {type: 'string'}}
  },
  model: (request, {signal}) => provider.complete(request, {signal})
});
if (result.status === 'complete') console.log(result.value);
```

This contract is provider-neutral; an adapter may map `responseSchema` to a
provider's native JSON mode, but the SDK validates the returned value itself. VS Code and CLI expose an opt-in read-only `generate_structured_output` tool backed by this contract, capped at 20 nested calls per run.
Schemas support only the documented bounded subset; references and arbitrary
JSON Schema extensions are rejected.

## Workspace backend contract

JavaScript `workspaceBackend.createWorkspaceBackend`, Python `WorkspaceBackend`,
and Rust `workspace_backend::WorkspaceBackend` implement
`codingagentlib/workspace-backend-v1`. A host supplies `prepare`, `execute`,
`cancel`, and `dispose` callbacks. Command requests use argv arrays rather than
shell strings, with bounded cwd, stdin, environment, timeout, and output. The
cwd must be a non-traversing relative path; Unix roots, drive paths, UNC paths,
and single-backslash Windows-rooted paths are rejected. The SDK validates
request IDs and returned receipts and enforces a prepare/run/dispose lifecycle.
All three SDKs enforce command deadlines and expose backend cancellation.
JavaScript and Python race execution against timeout/cancellation and wait at
most five seconds for cancellation cleanup; Rust runs its synchronous execute
callback on a worker thread and wakes the waiting call when `cancel()` is
invoked. VS Code/CLI use the JavaScript wrapper. The backend must enforce actual
process termination. A cancellation receipt does not prove that a remote
process stopped if the backend cannot confirm termination. Synchronous
callbacks can still block their host event loop/thread while the callback itself
is running.
Optional request fields must use their declared types; malformed cwd, stdin,
timeout, output-limit, or identifier values are rejected instead of silently
falling back to defaults. NUL is accepted in stdin and captured output text, but
not in argv or environment values. Hosts should report `dispose` failures as
cleanup warnings without replacing a completed execution result with a retryable
tool failure, since the command may already have produced side effects. VS Code
and CLI retain a bounded Code Mode audit event for cleanup warnings when the
native session store is still available.
Prepare requires a nonempty workspace identity of at most 120 UTF-8 bytes; an
optional revision is text limited to 256 UTF-8 bytes. Both reject NUL bytes.

### Optional E2B workspace backend

The JavaScript SDK provides `workspaceBackendE2B.createE2BWorkspaceBackend`
and the standalone `@tlal/agent-workspace-e2b` package. Install the optional
`e2b` 2.6.2+ peer dependency and configure `E2B_API_KEY`. The adapter uses the
official `Sandbox.create`, filesystem and command APIs; it disables sandbox
internet access at creation. VS Code and CLI ask for a separate interactive
approval before the trusted adapter factory runs, then keep the existing
per-code-step approval.

Before creating a sandbox, it builds a bounded workspace snapshot: at most
2,000 files, 2 MiB per file, and 20 MiB total by default. In Git workspaces the
file list comes from Git and respects standard ignore rules; outside Git it
walks regular files and skips common generated directories. It excludes common
secret filenames (such as `.env`, `.npmrc`, private-key files and credential
files) and skips symlinks. These name rules are a convenience, not a secret
scanner; review the workspace before approving remote transfer. The sandbox
template must provide Node.js and any dependencies needed by the project,
because outbound internet is disabled and ignored dependency directories are
not uploaded.

After each approved command, changed files are downloaded under a 10 MiB cap.
The adapter checks every local file against its snapshot hash before replacing
or deleting it; concurrent changes stop synchronization rather than being
overwritten. New files are restricted to safe paths beneath the workspace.
The sandbox is killed during backend disposal. E2B provider availability,
account limits, template contents and remote isolation still require live
qualification.

## Trusted host tool adapters

The JavaScript SDK exports `hostTools.createHostToolAdapter` for host-owned
callback tools. Adapter IDs are short lowercase slugs; tool names must use the
`adapter_<id>_` prefix to avoid replacing built-in capabilities. Each adapter
registers at most 16 schema-validated tools, each marked `read`, `edits`, or
`commands`, and each result is bounded to 64 KiB of JSON. Callback code is
trusted host code: the adapter does not sandbox it, persist it, or approve it.
Hosts must bind current permission checks and a separate human approval to each
invocation, and rebind callbacks from trusted code when resuming sessions.
The JavaScript factory accepts an optional `dispose({adapterId})` callback and
returns an idempotent async `close()` method. VS Code closes the adapter at run
teardown; the CLI closes it with its host. Cleanup errors are reported without
skipping worker shutdown.

The contract does not launch processes, create isolation, persist handles, or
grant access. Hosts must bind callbacks to their existing workspace selection,
permission checks, cancellation, and sandbox boundary. The VS Code and CLI
bundles include the canonical JavaScript helper and accept an explicitly trusted
workspace adapter for Code Mode; provider-specific implementations and remote
isolation qualification remain host-owned.

## Code Mode executor contract

JavaScript `codeMode.runCodeMode`, Python `run_code_mode` and
`run_code_mode_async`, and Rust `code_mode::run_code_mode` implement
`codingagentlib/code-mode-v1`. Each loop
passes model-generated code to an injected trusted executor. The executor may
use its private runtime state and tools, but returns only `{modelOutput,receipt?}`:
the bounded `modelOutput` is the only executor result copied into later model
history. Receipts are sent to the host event callback and never become model
context automatically. Submitted code is represented in the audit by a SHA-256
digest.
All three parsers accept plain code and fenced JavaScript, TypeScript, Python,
or Rust code. Malformed JSON-looking text falls back to code; a parsed response
object uses the shared `code`, `done`, and `summary` fields.

The loop bounds goals to 64,000 bytes, context to 256,000 bytes, code to 32,000
UTF-8 bytes, model output to at most 32,000 bytes, receipts to 1 MB, and the run
to at most 100 steps. Context and model output are secret-redacted before they
enter later model requests. JavaScript races pending callbacks against its
`AbortSignal` and sets `error.uncertain` when cancellation interrupts an
executor; Python raises `CodeModeCancelled` with `uncertain=True` for the same
case, including the async callback form; Rust returns
`code_mode::UncertainCodeModeExecution` if cancellation is observed during or
immediately after the executor callback. Cancellation during a model call is
not marked uncertain. Python `run_code_mode_async` awaits asynchronous model,
executor and event callbacks, and cancels pending callback tasks when the
supplied event's `is_set()` becomes true. Host callbacks must honor the
cancellation signal to stop their underlying transport or process; the loop
cannot undo work already started. Synchronous Python callbacks run inline and
should not block an async event loop. The executor still owns its execution
timeout. The SDK does
not evaluate code, sandbox callbacks,
persist executor variables, approve tool calls, or change permissions. A model
callback is not a security boundary. Do not bind arbitrary model code to a host
executor unless that executor enforces the active allowlists, permission
ceiling, cancellation and OS isolation. Existing Python CodeAct and script
tools remain separate host execution features. VS Code and the built-in CLI
provide opt-in Code Mode. By default, each generated JavaScript step requires
Linux Bubblewrap and runs in a no-network boundary with the workspace as its
only writable host mount; the exact code step is separately approved before
execution. Hosts without that profile must supply an explicitly trusted
workspace adapter. A trusted CommonJS
adapter can be selected with VS Code's machine setting
`codingagent.workspaceBackendAdapterPath` or CLI `--workspace-backend-adapter`;
the host requests separate interactive approval before invoking the custom
adapter factory or preparing its backend, because that work may transfer
workspace data or perform remote operations. Every generated step also receives
its own approval. CLI `--yes` does not bypass either approval.
The host requires saved command permission, rejects Plan and command-sandbox
runs, and validates every backend receipt against `workspace-backend-v1`.
Adapters run with extension/CLI host privileges; provider-specific adapters
remain independently qualified work.

## Trusted host tool adapters

JavaScript `hostTools.createHostToolAdapter`, Python
`create_host_tool_adapter`, and Rust `host_tools::HostToolAdapter` validate a
host-authored set of 1–16 tool definitions and a callback. Names are namespaced
by a short adapter ID, definitions and arguments are schema-checked, callback
arguments and JSON results are each capped at 64 KiB, and edit/command
permissions are checked by the helper as well as the host. VS Code's machine setting
`codingagent.hostToolAdapterPath` and CLI
`--host-tool-adapter PATH` load an explicitly trusted CommonJS module for a
single-agent Build run. Every call displays redacted arguments and requires a
fresh local approval; CLI `--yes` does not bypass this approval. The callback
runs with host process privileges. Adapter callbacks are run-local and never
serialized into a session or profile. Do not treat model callbacks or tool
schemas as a sandbox.

Each helper can also produce callback definitions for a generic core:
JavaScript `adapter.coreTools()`, Python `adapter.async_core_tools()` for
`CoreAgent.register_tool` with `await async_run`, and Rust
`adapter.into_core_tools()` for `CoreAgent::register_tool`. Generic core tool
callbacks receive `permissions` with `allowEdits` and `allowCommands` from the
active run; the core checks the tool's declared permission before dispatch.
Hosts still own approval policy, callback lifetime and registration/revocation
revisions. Python's synchronous run requires synchronous callbacks; use the
async adapter definitions with `async_run`.
Python adapters accept an optional sync or async disposer and provide
`await adapter.close()`. Rust adapters accept an optional disposer through
`HostToolAdapter::new_with_disposer`; call `close()` to observe cleanup errors.
For `into_core_tools()`, the disposer runs once when the last generated core
callback is dropped. A disposer error during Rust drop is ignored, so hosts
that need to observe it should close the adapter before conversion.

```js
const result = await codeMode.runCodeMode({
  sessionId,
  goal,
  model: (request, {signal}) => provider.complete(request, {signal}),
  execute: (code, run) => isolatedHost.execute(code, run),
  onEvent: event => auditStore.append(event)
});
```

`isolatedHost.execute` must enforce the same session permission ceiling as the
rest of the host and return only the selected text needed by the next model
turn. It must not hand the model a full tool trace through `modelOutput`.

## Bounded tool-output context

The generic SDK cores can project oversized successful tool results into a
bounded model-facing preview while leaving the session-store event and host
`onEvent` receipt untouched. This is opt-in. The limit applies per result, from
64 bytes through 1,000,000 bytes; it does not cap the total request. The
projection serializes the redacted result as compact, key-sorted UTF-8 JSON.
Oversized values become `codingagentlib/tool-output-ref/v1` objects containing
the preview, original byte length, SHA-256 digest and, when available, an opaque
host reference.

JavaScript configures `toolOutputContext: {maxBytes, spill}`;
`maxBytes` defaults to 8192 when that option is supplied. The asynchronous
`spill(bytes, metadata)` callback receives redacted UTF-8 bytes and
`{sessionId, callId, tool, bytes, sha256}`, and returns an object reference or
`null`. Python uses `tool_output_context={'max_bytes': 8192, 'spill': callback}`
with a synchronous callback. Rust leaves projection disabled by default; set
`CoreOptions.tool_output_max_bytes` and optionally provide
`CoreOptions.tool_output_spill`, a synchronous host callback with the same byte
and metadata inputs. All three expose a standalone event-projection helper.

The SDK does not create a file or remote object store. With output projection
enabled, each generic core adds a read-only `read_tool_output` tool unless the
host supplied a tool of that name. It pages the original successful result from
the owning session's retained event history, after redaction; pages are capped
at 2,000 Unicode characters and remain visible without recursive projection.
The core still applies its normal tool-call guardrails and authorization policy.
A host-supplied tool remains responsible for its own session/tenant checks and
for expired or missing spill references. Without a spill callback, the stored
receipt remains complete but the model sees only the preview until it calls the
reader. Keep projection opt-in when a tool's full result is needed in the next
model turn.

## Bounded model-history context

Rust generic `CoreAgent` can opt into a soft model-history budget with
`CoreOptions.history_budget` (8,000–500,000 serialized characters). When the
request exceeds it and the current tool catalog includes `read_history`, the
core sends a selected event view that retains recent turns, explicit reference
snapshots, follow-up instructions, the latest user/task/repair event and the
latest history read. `historyView` maps retained indexes and omitted ranges back
to the append-only session offsets. If history retrieval is unavailable, the
core sends the full history and reports `retrieval-unavailable`; pinned events
may also exceed the soft budget. The saved event log and host event receipts are
never compacted or deleted. This limits model request history; it does not
summarize omitted content or guarantee semantic preservation.

## Run acceptance rules

Generic JavaScript `createAgent({acceptanceRules})`, Python
`CoreAgent(acceptance_rules=...)`, and Rust
`CoreOptions.acceptance_rules` accept bounded rules containing a unique `id`,
`title`, registered `tool`, optional JSON pointer `match` checks against tool
arguments, and required JSON pointer `checks` against tool results. Supported
check operations are `equals`, `contains` and `exists`; checks are data only and
execute no code. Each language limits a run to 100 rules, 100 checks per rule,
128 KiB of normalized rule JSON, 120/240/120 UTF-8 bytes for rule IDs/titles/tool
names, 1024 bytes per JSON pointer and 200 characters per check label. Each rule
is evaluated against its latest matching recorded tool result. By default, a
later successful write makes the result stale. The
current report is included in each model request; a complete response is
rejected while any rule is pending, stale or failed, with at most three repair
attempts before the run waits. Successful completion results carry the passing
report. This covers recorded results and edits only; it does not certify
external changes or whether the rule itself is adequate. The JavaScript and
Python portable packages include the helper modules used by their generic
cores.
The JavaScript, Python and Rust tool-output modules also expose
`pageToolOutput` / `page_tool_output` for retained results. It applies the same
secret redaction, key-sorted JSON serialization, Unicode-character offsets
(1–2,000 characters), and SHA-256 digest in all three runtimes. This is a
formatting helper, not an authorization or storage layer; a host reader still
owns session checks and deciding whether its referenced bytes remain available.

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

Optional stores are `DirectorySessionStore` (JavaScript, Python and Rust) and
`SQLiteSessionStore` (Python-only). The directory stores share
`codingagentlib/directory-session-store-v1`: an unambiguous length-prefixed
UTF-8 tenant/session identity hash, `.json` snapshots, `.lock` owner files,
private 0700/0600 POSIX modes, 16 MiB snapshot bounds and a shared safe-integer
revision ceiling. They read legacy Node snapshot names and write new saves under
the shared hash; stop older Node hosts before switching versions so the legacy
lock check can prevent mixed-version writers. Node/Rust use atomic replacement;
Python syncs its temporary file and containing directory where supported.
SQLite commits transactionally but is not readable by the directory stores.
Directory leases persist across normal process restarts. A crashed owner's
lease is intentionally not stolen: an administrator must confirm the owner
stopped and reconcile pending work before removing the stale lock.
Atomic writes/transactions do not promise power-loss durability on every
filesystem. Stores are not encryption or access control against other processes
running as the same OS user.

## Rust async session persistence

Rust additionally exposes `async_session_store::AsyncSessionStore` for custom
async runtimes, with `MemoryAsyncSessionStore` as a volatile implementation.
Its lease/load/save operations are awaitable and `save` receives an expected
revision. It is not yet accepted by Rust `CoreAgent`; Temporal workflow support
remains open until the agent loop can await storage, model and tool operations
as deterministic workflow commands and Activities.

Import `AsyncSessionStore` and `MemoryAsyncSessionStore` from
`codingagentlib::async_session_store`. Implementations must serialize calls,
atomically compare the expected revision on save, and keep retryable operations
idempotent. `MemoryAsyncSessionStore` is volatile and intended for local async
hosts. The existing Rust `CoreAgent` remains synchronous and does not accept
this trait yet.

Rust also exposes `temporal_session_store::TemporalSessionStore`, which adapts
host-proxied Temporal Activities to `AsyncSessionStore` without adding a
Temporal crate dependency. `TemporalActivities::new` takes async `acquire`,
`release`, `load` and `save` callbacks. Requests use the shared
`codingagentlib/temporal-session-store-v1` shape and stable IDs for retryable
lease and save operations; snapshots default to a 1 MiB cap. The workflow host
owns Activity policies and durable storage. This adapter does not make the
synchronous Rust `CoreAgent` replay-safe or provide async model/tool execution.
The shared request and revision contract is recorded in
[`conformance/temporal-session-store-v1.json`](conformance/temporal-session-store-v1.json).

Rust also provides `prefect_session_store::PrefectSessionStore` over
`AsyncSessionStore`. `PrefectTasks::new` accepts host-owned async task callbacks
for acquire, release, load, and save. Requests use the
`codingagentlib/prefect-session-store-v1` identity, stable operation IDs, and
bounded object snapshots. The save task must atomically compare the expected
revision and return the next revision. Prefect remains a host dependency; this
adapter does not add an async Rust `CoreAgent` execution contract.
The shared request contract is recorded in
[`conformance/prefect-session-store-v1.json`](conformance/prefect-session-store-v1.json).

### Prefect JavaScript session store

`prefectSessionStore.createPrefectSessionStore(tasks)` adapts four host-owned
Prefect task callables (`acquire`, `release`, `load`, and `save`) to the async
JavaScript `SessionStore` contract. The adapter imports no Prefect package.
Each task receives a bounded JSON request; acquire, release, and save requests
carry stable operation IDs so host tasks can deduplicate retries. Save must
atomically compare `expectedRevision` and return the next revision. Snapshots
must be finite plain JSON objects and default to a 1 MiB cap. The JavaScript
adapter rejects accessors, sparse arrays, cycles, non-finite numbers, custom
object prototypes, and nesting beyond 100 levels. The host owns task definitions,
storage, retries, idempotency, and cancellation; this is task persistence, not
workflow replay. The standalone package is `@tlal/agent-store-prefect`.

Generic SDK runs accept an optional caller-selected session identity
(`sessionId` in JavaScript, `session_id` in Python, and `CoreAgent::run_with_id`
in Rust), restricted to
1–128 ASCII letters, numbers, dots, underscores or hyphens. Durable hosts can
bind a workflow/task ID to the saved session and resume it after restart. The
store still must be durable, and the host must resume the existing ID after an
interruption; starting again with an ID already in use fails the store's
revision check rather than overwriting the saved session. This stable-ID hook
does not itself add Temporal or other engine-specific checkpoint semantics.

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
  app: 'example-client',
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

## Conversation search

All three portable SDKs provide a bounded BM25 search over session event arrays,
session snapshots and Wisper archives. It indexes full tool-start/result payloads,
messages, agent events and retained compaction summaries in memory; no persistent
index or provider call is required. Results include the source collection, item
index, event kind, BM25 score and a bounded secret-redacted preview. Use the source
and index to inspect the full original record. Defaults are `limit=10`, `k1=1.2`
and `b=0.75`; result limits are 1–100.

```js
const { searchConversation } = require('./javascript/conversation-search.js');
const hits = searchConversation(sessionSnapshot, 'fixture failure in pytest', { limit: 5 });
```

The public entry points are JavaScript `conversationSearch.searchConversation`,
Python `codingagentlib.search_conversation(source, query, limit=10, k1=1.2, b=0.75)`
and Rust `conversation_search::search_conversation(&source, query, limit, k1, b)`.
Search is lexical: a missing match does not mean the information is absent. It
does not search files or records outside the supplied conversation data.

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
  dispatches a tool. JavaScript closes async iterators through the async-iterator
  protocol, Python explicitly closes sync and async iterators, and Rust drops the
  consumed iterator on exit. Python calls `close`/`aclose` when exposed on
  completion, cancellation, loop detection and size or parse failure. Transport
  cancellation still depends on the adapter wiring its iterator cleanup to the
  request. Python cancellation-aware model callbacks can accept the run's
  `cancel_event` so the provider adapter can interrupt an in-flight request;
  existing one-argument callbacks remain supported. `async_run` also cancels a
  pending awaitable model call, async stream read or async tool callback when
  that event is set; a started tool stays pending and is reported as uncertain.
  Sync callbacks must check the event themselves. Hosts streaming outside
  generic buffering remain responsible for applying the incremental guard and
  stopping transport I/O.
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
are not silently migrated or granted new permissions. The generic cores advertise
`model-cancellation`: JavaScript passes an `AbortSignal`, Rust passes a
`CancelHandle`, and Python supports both legacy `model(request)` and opt-in
`cancel_event` callbacks, with async cancellation races in `async_run`. JavaScript
races pending model and tool promises plus stream reads against abort; cancellation
returns promptly while a started tool stays pending as `uncertain_tool_call`.
Callbacks still need to connect cancellation to their underlying transport or work.

### Documentation lookup

JavaScript `internetResearch.lookupDocumentation`, Python
`codingagentlib.lookup_documentation`, and Rust
`research::lookup_documentation` implement
`codingagentlib/docs-lookup-v1`. Supply host-owned search, page-fetch, selection,
and approval callbacks. The flow requires literal approval before sending the
query and again before fetching the user-selected result set. It caps the query
at 1,000 characters, results at five, and each excerpt at 12,000 characters;
only public HTTPS result URLs are accepted. Returned page text is marked
untrusted and fetch failures are per-source receipts. The SDK performs no network
request without supplied callbacks, adds no permissions, and provides no approval
UI. The JavaScript and Python SDK extension packages include the helper.

### Model attribution in history

The generic cores advertise `model-attribution`. An optional callback can add a
bounded `{model, provider?, route?}` label to each successful `model_response`
event. JavaScript uses `modelAttribution`; Python uses `model_attribution`; Rust
uses `CoreOptions.model_attribution`. The JS/Python mosaics expose an attribution
lookup automatically; Rust `ModelMosaic::into_model_with_attribution()` returns
the model callback and matching attribution callback. Labels pass the existing
secret redactor and strict identifier validation, stay outside the model's
response object, and remain alongside the producing turn in history. Later model
requests receive that history label with an instruction that it describes
routing only. Hosts own provider identity and must keep route/model labels free
of credentials. Unconfigured attribution leaves session and replay formats
unchanged.

### Prompt cache diagnostics

JavaScript `cacheDiagnostics.analyzePromptCache`, Python
`codingagentlib.analyze_prompt_cache`, and Rust
`cache_diagnostics::analyze_prompt_cache_default` implement
`codingagentlib/prompt-cache-diagnostics-v1`. They compare provider-reported
cached-input tokens for each exact model over a recent seven-day window and the
preceding seven-day baseline. A possible collapse is reported only when both
windows meet the minimum eligible-token threshold, the baseline hit rate was at
least 50%, and the rate dropped by at least 30 percentage points. Missing cache
counts are excluded, never treated as zero. Thresholds and window length are
configurable; no prompts or responses are read. VS Code and CLI usage reports
include this diagnostic when the retained receipts contain enough data.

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
cores use `conformance/loop-detection-v1.json` for repeated-call, repeated-result,
alternating-call and repeated-semantic-response detection, nudge behavior and invalid configuration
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
