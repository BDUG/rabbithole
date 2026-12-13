# Coding Agent and SDK reference

A complete, practical reference for building, extending, and operating the TLAL OS Coding Agent across **Python**, **JavaScript/TypeScript**, **Rust**, the **CLI**, and the **Browser Suite UI**.

---

## Architecture at a Glance

```mermaid
flowchart TB
    Host["Host / Suite UI / CLI"] --> Driver["Orchestrators: ReactAgent · TreeSearch · CodeAct · Agentless · StateGraph · MultiAgent · Reflexion"]
    Driver --> Decision["Optional Decision Model (off / assist / gate) & Model Mosaic"]
    Driver --> Runtime["Guarded Workspace Runtime (agent_runtime.py / Rust Runtime)"]
    Runtime --> Tools["File Tools · Navigation (AST/TS) · uv PythonEnvs · ScriptLibrary (script_run) · Workflows · Skills"]
    Runtime --> Memory["MemoryManager + UnifiedMemorySuite (StructMem · egGENT · A-MEM · MAGMA · GAM)"]
    Driver --> Providers["Host-Owned Providers: OpenAI · Anthropic · Gemini · Ollama (+ with_retry)"]
```

---

## 1. Python SDK

Install or import directly from the repository root (`from codingagentlib import ...`).

### 1.1 `ReactAgent` (ReAct + Context Compaction + Memory + Decision Model)
```python
from codingagentlib import ReactAgent
from codingagentlib.python.providers import openai_model, with_retry

model = with_retry(openai_model(
    endpoint="http://127.0.0.1:8000/v1/chat/completions",
    model_id="gpt-4o-mini",
    request=post_json,
))

with ReactAgent("/path/to/workspace", ["python3", "uv"]) as agent:
    result = agent.run(
        "Add unit tests for parser.py and verify they pass",
        model,
        allow_edits=True,
        allow_commands=True,
        remember_sessions=True,   # default True; set False to disable recall & persistence
        decision_mode="assist",   # optional: "off" | "assist" | "gate"
        max_steps=40,
    )
```

### 1.2 Beyond-ReAct Orchestrators

| Pattern | Python Class / Function | Best For |
| --- | --- | --- |
| **Tree Search (MCTS / LATS)** | `TreeSearchAgent` | Exploring competing patches with UCB1 + workspace snapshot backtracking |
| **Code-as-Action (CodeAct)** | `CodeActAgent` / `CodeActREPL` | Multi-step data/file manipulation in a persistent stateful Python REPL |
| **Agentless 3-Phase Pipeline** | `AgentlessPipeline` | Deterministic Localize → Multi-candidate Patch → Regression Test Selection |
| **Cyclical State Machine** | `StateGraph`, `END` | Explicit `code -> lint -> test -> code` workflows with conditional edges |
| **Planner–Executor Isolation** | `PlannerExecutorAgent` | Frontier planner builds a task DAG; isolated executors run each subtask |
| **Multi-Agent Collaboration** | `MultiAgentOrchestrator` | Read-only Searcher → isolated Coder → Tester → Reviewer merge gate |
| **Enforced Pre-Retry Reflexion** | `ReflexionLoop` | Forces verbal self-critique + immediate lesson capture after failures |

#### Spec-Driven Development (SDD) Runtime Gate
```python
from codingagentlib import Runtime

rt = Runtime("/path/to/workspace")
sid = rt.start({"goal": "Refactor auth", "allowEdits": True, "requireSpec": True})["id"]
# Edits raise PermissionError until an approved specification is recorded:
rt.dispatch({"op": "approve_spec", "session": sid, "spec": "1. Keep JWT API compatible. 2. Add expiry tests."})
```

### 1.3 `uv` Python Environments & `ScriptLibrary` (`script_run`)
- `PythonEnvironments` manages isolated `.venv` environments under `.suite-agent/pyenvs/<name>/`, preferring `uv` (`uv venv` / `uv pip`) and falling back to stdlib `venv` + `pip`.
- `script_run` runs managed, inline, or `libraryId` scripts with PEP 723 `# /// script` dependency bootstrap, `agent_io.load_input()`, `agent_io.emit()`, `AGENT_ARTIFACT_DIR`, and automatic credential/path-screened capture into `ScriptLibrary`.
- `script_run` is also supported as a `suite-tool-workflow/v1` / `v2` step in `agent_workflows`, and `providers.tool_schemas(TOOLS, provider=...)` automatically converts `Runtime` `arguments` maps into JSON Schema `parameters`.
- For Portable SDK v1 (`create_agent` / `CoreAgent`), use `runtime_tools(runtime, ...)`, `script_tools(runtime, ...)`, `program_tools(runtime, ...)`, or standalone `script_library_tools(script_library, pyenvs=...)`:

```python
from codingagentlib import Runtime, create_agent, script_tools, program_tools

with Runtime('/path/to/workspace', ['python3']) as rt:
    tools = script_tools(rt, allow_edits=True, allow_commands=True) + [
        t for t in program_tools(rt, allow_edits=True, allow_commands=True)
        if t['name'] in {'run_command', 'read_command_output'}
    ]
    agent = create_agent(model=my_model, tools=tools)
    res = agent.run('Generate and run helper script', allow_edits=True, allow_commands=True)
```

Portable SDK hosts can add phase-specific, deny-only checks. They run before
inference or tool effects and receive redacted copies of the event/state data:

```python
agent = create_agent(
    model=my_model,
    tools=tools,
    guardrails=[{
        'id': 'deny-delete-tool',
        'phases': ['tool_call'],
        'check': lambda ctx: (
            {'action': 'deny', 'reason': 'Use the reviewed deletion workflow.'}
            if ctx['value'].get('tool') == 'delete_file' else True
        ),
    }],
)
```

Guardrail exceptions and ambiguous decisions deny. Existing tool permissions and
command allowlists still apply; protect local session stores and event callbacks,
which may retain original tool receipts. See the [guardrail reference](../../codingagentlib/SDK.md#guardrails).

### 1.4 Memory Management & 5 Memory Architectures
- **Session Persistence by Default**: `rememberSessions=True` recalls prior sessions (`agentMemory.previousSessions`), `MemoryManager` items, and `UnifiedMemorySuite` evidence on each `turn`, and captures episodes/lessons on `finish`. Pass `remember_sessions=False` (or `--no-remember-sessions` in CLI) to opt out.
- **`MemoryManager`**: 6 layered kinds (`fact`, `lesson`, `episode`, `preference`, `procedure`, `note`), importance + recency decay + usage scoring, near-duplicate merging, TTL expiry, `consolidate()`, and per-session `scratchpad`.
- **`UnifiedMemorySuite`**:
  - **StructMem** (`memory_struct`): Typed, schema-validated records (`entity`, `file_summary`, `api_contract`, `error_pattern`, `decision`, `config`, `dependency`).
  - **egGENT** (`memory_graph` `eggent_query`): Episodic `State -> Action -> Observation -> Outcome` trajectory graph.
  - **A-MEM** (`memory_graph` `amem_add` / `amem_search`): Zettelkasten atomic notes with bidirectional linking and dynamic neighbor evolution.
  - **MAGMA** (`memory_graph` `magma_add` / `magma_link` / `magma_query`): 4-view graph (`semantic`, `temporal`, `causal`, `entity`) with intent routing & Reciprocal Rank Fusion (RRF).
  - **GAM** (`memory_research`): Memorizer page store + iterative multi-hop Researcher synthesis.

### 1.5 Per-Session Skills
- `skill_save` with `scope="session"` stores overrides in `session['sessionSkills']` without mutating workspace-global `skills.sqlite3`. Use `skill_reset` to revert back to the workspace skill.

---

## 2. JavaScript / TypeScript SDK

```js
const {
  LocalRuntime,
  StateGraph,
  END,
  treeSearch,
  beyondReact,
  context,
  providers,
} = require('./codingagentlib/javascript');

// Multi-provider + retry
const model = providers.withRetry(
  providers.anthropicModel({ modelId: 'claude-sonnet-4-20250514', apiKey: process.env.ANTHROPIC_API_KEY })
);

// Conversation compression
const compacted = context.compressConversation(events, { keepRecent: 12 });

// Expose generated scripts & programs to Portable SDK v1 (createAgent)
const { createAgent } = require('./codingagentlib/javascript');
const tools = [
  ...await runtime.scriptTools({ allowEdits: true, allowCommands: true }),
  ...(await runtime.programTools({ allowEdits: true, allowCommands: true })).filter(t => t.name === 'run_command'),
];
const core = createAgent({ model, tools });
await core.run('Run script and command', { allowEdits: true, allowCommands: true });
```

TypeScript definitions are provided in `core.d.ts`, `contracts.d.ts`, `graph-memory.d.ts`, `mosaic.d.ts`, and `providers.d.ts`.

---

## 3. Rust SDK

- **Portable Core (`--no-default-features`)**: `create_agent`, `CoreAgent`, `mosaic::ModelMosaic`, `graph_memory::ProjectGraphMemory`, `beyond_react::{StateGraph, END, tree_search, agentless_pipeline, reflexion_run, multi_agent_orchestrate}`.
- **Native Coding (`default` feature)**: `Agent::new(workspace, commands)` with guarded file tools, AST/navigation, verification binding, `delete_script`, `codingagent-worker`, and `core_tools` / `script_tools` / `program_tools` for `core::create_agent`.

```sh
cargo test --locked --no-default-features --manifest-path codingagentlib/rust/Cargo.toml --test core --test beyond_react
```

---

## 4. CLI Reference

```sh
# Run ReAct loop (with optional decision model and session memory opt-out)
python3 -m codingagentlib.cli --workspace . react --goal "Fix tests" --allow-edits --allow-commands

# Manage uv / venv Python environments
python3 -m codingagentlib.cli --workspace . env create --name data
python3 -m codingagentlib.cli --workspace . env install --name data httpx pydantic

# Manage ScriptLibrary
python3 -m codingagentlib.cli --workspace . scripts list
python3 -m codingagentlib.cli --workspace . scripts run --id my-script --input '{"x": 1}'

# Manage MemoryManager & UnifiedMemorySuite
python3 -m codingagentlib.cli --workspace . memory stats
python3 -m codingagentlib.cli --workspace . memory research --query "auth token expiry"
```

The Python CLI above manages `ReactAgent`, Python environments, scripts and
memory. RabbitHole also provides a separate headless CLI backed by the same Rust
worker and controller used in VS Code. Build it from `codingagentlib/vscode`
with `npm run build:native`, then run `node src/cli.cjs --help`; its current
run/session/tool/resource, managed-script and project-knowledge commands,
portable profile handling, attachment input and permission defaults are documented in the
[RabbitHole CLI guide](../../codingagentlib/vscode/README.md#headless-cli). The
full CLI parity target is tracked in the
[headless CLI specification](../../specs/VSCODE-CLI-SPEC.md).

For phone access, the RabbitHole CLI can run a foreground Telegram bridge with
its bot token supplied by an environment variable. Pairing data stays in a
private CLI directory; `telegram status` reports whether the service and token
are available, and `telegram disconnect` stops the poller before clearing the
pairing. The bot supports task status and a locally approved task stop; remote
run and resume requests also require a live terminal approval. See the
[Telegram section of the CLI guide](../../codingagentlib/vscode/README.md#headless-cli).

For example, `rabbithole --workspace . run --profile team.agent-profile.json
--attach docs/architecture.pdf --goal "Review the design"` applies validated
profile guidance and bounded reference data to the run. Attachments are treated
as untrusted context, profile settings are not applied, and the normal run
approval and native permissions still apply.

For MCP, create a private connection JSON file and run
`rabbithole --mcp-storage ~/.config/rabbithole/mcp mcp connect server.json`.
The CLI stores credentials separately from VS Code, and each server must be
selected with `--mcp CONNECTION_ID` on a Build run. The user reviews discovered
schemas before the model sees them and confirms every proposed remote call;
`--yes` does not bypass those per-call prompts. See the CLI guide for supported
management commands and permissions.

RAG profiles and staged source content use a separate private CLI store. Add
sources with `rag sources add`, review deterministic chunks, and use
`rag index staged` to confirm each remote destination. `run --rag` opts one run
into the active provider's read-only search tool; its endpoint and collection
appear in run approval. The CLI can also ask the configured model for a
tool-free chunking proposal and save the reviewed plan for indexing.

For project graph reference data, use `knowledge refresh|query|export`; graph
writes require the current revision and confirmation. Managed scripts remain
bound to a native session: `scripts write new analyze.py --input analyze.py
--expected-hash missing --allow-edits --allow-commands --allow-command python3` creates a dedicated session,
and `scripts run SESSION_ID analyze.py --interpreter python3 --allow-command
python3` runs with the session's saved permissions. (The
`--allow-commands` grant is saved at session creation; do not repeat it to
elevate an existing session.) The
headless extension CLI does not create Python environments or install packages.

For the local Agent Multiplexer board, run `multiplexer list`, then pass its
revision to `multiplexer queue TASK_ID` and `multiplexer run TASK_ID`. The CLI
reviews provider route, permissions, tools, dependencies and verification before
starting a built-in task, stores the attempt/session/usage on the board, and
leaves review-required results in `review` until `multiplexer approve`. It does
not execute worktree or external-CLI tasks, run schedules, or sync shared
boards.

---

## 5. Standalone SDK Packaging

Build independent Python and npm packages locally (no registry upload):

```sh
python3 codingagentlib/scripts/package_sdk.py --out /tmp/sdk-packages
```

Packages emitted: `codingagentcore`, `codingagentextensions`, `codingagentmemory`, `codingagenttools`, `codingagentproviders`, `codingagentstore`, `codingagentcoding`, `agent-core`, `agent-extensions`, `agent-memory`, `agent-store-node`, `agent-provider-openai`, `agent-coding`, and `agent-ui-bindings`.

## 6. Extension pack: durable governed Python jobs

The [Extension Pack reference](../../codingagentlib/extension_pack/README.md)
describes an opt-in **Python generic SDK host adapter**. Import it from
`codingagentlib.extension_pack`, separately from `codingagentlib.python.extensions`
and the standalone `codingagentextensions` MCP/delegation package. It needs Python
3.10+, Git and POSIX file locks. Docker is optional; the existing JavaScript/Rust
SDKs do not gain this pack automatically.

Run the complete credential-free example from the repository root:

```sh
PYTHONPATH=. python3 codingagentlib/examples/extension_pack_demo.py
```

The example uses a real temporary Git repository and namespaced MCP read tool.
Its observable sequence is:

1. The host injects its model callback, public tools and extension configuration
   into `create_agent` using `pack.core_options`.
2. The callback requests `demo.inspect`; the existing SDK validates/dispatches it
   and stores its typed `tool_result` receipt. MCP tools require command permission
   even when the underlying callback only reads.
3. The model proposes completion. Missing current-source verification causes a
   persisted `verification_required` escalation; the next boundary returns
   `waiting` with a structured ask-for-help question.
4. The host runs a real `git diff --check` through the configured verifier, resolves
   the escalation and uses the SDK's ordinary `resume` method. Completion succeeds
   without repeating the earlier read.
5. Output includes the terminal result, retained checkpoint count,
   `auditChainValid` and the reserved token/micro-USD ledger. IDs/timings vary;
   this deterministic model makes no provider requests.

The demo configures only its named Git check. The production defaults additionally
require security and reviewer receipts; running the demo does not constitute SAST,
security review or browser verification of your application.

### 6.1 Configure the host before constructing an agent

`ExtensionPack(repository, state_directory, ...)` stores private job state outside
the source tree. `core_options` composes public policies, wraps registered callback
results for redaction, adds bounded conventions context and forwards redacted host
events. Configure `set_routing` first if token/cost limits are required: `Tier`
contains a host model callback, declared output ceiling and conservative per-token
prices in integer micro-USD. Bind that ceiling in the provider transport. Unknown
pricing/output bounds produce a warning rather than an invented monetary guarantee.

File configuration is data: tracked `.extension/policy.json` and
`.extension/verification.json`, repository `.agents/agents/*.md` /
`.extension/agents/*.md`, and `.agents/skills/*/SKILL.md` /
`.extension/skills/*/SKILL.md`. Explicit options take precedence. An explicit policy
object replaces the bundled policy; it does not merge omitted safety rules back
in. Persona definitions guide host-launched agents and do not launch agents.

### 6.2 Resume approvals, verification and checkpoint branches

| Waiting reason | Trusted host action | Resume behavior |
| --- | --- | --- |
| `approval_required` | Inspect `gateway.pending(session)` and call `approve_pending(session, actionSignature)` for the exact action | Approval is single-use; host edit/command permissions must still be granted |
| `verification_required` | Run every missing configured check with `verification.run`; then `resolve_escalation(session, resolution)` | Other sessions' receipts, failed checks and stale source digests remain rejected |
| `retry_threshold` / conflicting requirements | Resolve the cause, then record an operator resolution through `resolve_escalation` | A successful callback resets that operation's failure counter; changing exception text alone does not bypass the threshold |
| Budget exhaustion | Increase the reviewed routing ceilings, rebuild the configured host if needed, then use normal SDK resume | Reservations persist; checkpoint branches share the original job ledger |
| Uncertain host tool outcome | Reconcile actual effects through the SDK's pending-call API | Neither restart nor checkpoint branching blindly repeats the effect |

`store.checkpoints(tenant, session)` lists retained safe boundaries.
`store.fork(tenant, session, checkpoint_id)` returns a new resumable session;
it preserves earlier receipts and does not execute tools. It restores agent state,
not databases or arbitrary external side effects. Restore corresponding source
and artifact snapshots before replaying writes. Reopen the same private state
directory after a process restart; keep the same tenant identity.

### 6.3 Host responsibilities and optional capabilities

The host supplies real deterministic/security/browser/reviewer check callbacks,
OAuth/Bearer acquisition plus peer identity verification, and model streaming/auth.
`TrustedA2A` discovers live trusted Agent Cards and delegates through the existing
A2A client. `DomainMCP` prefixes names and filters server-side responses before
model context. A2A bridges remain separate from MCP tools.

For local agents the host supplies launch and lifecycle events. Feed
`subagent.started` to `subagent_lifecycle` and use its returned workspace for the
launch; forward merge/abort/recovery events for owned-tree cleanup. Save needed
temporary artifacts before abort/crash recovery. The adapter itself launches no
agents and creates no PRs.

`Sandbox` uses a reviewed digest-pinned Docker image, non-root UID, network none,
read-only source/root, resource limits and an in-container deadline. Code-action
results are data; host policy still governs writes. Missing optional capabilities
warn or leave verification unmet. `interactive=False` emits no UI payloads;
interactive sinks may receive AG-UI snapshots/deltas and A2UI review prompts.

Read the [requirement/evidence map](../../specs/EXT-IMPLEMENTATION.md) and
[observed status](../../specs/APPS-STATUS-REPORT.md) for qualification boundaries.
The ordinary SDK remains usable without this optional adapter.

## 7. Two-view UI and message trace

The [two-view example](../../codingagentlib/examples/two-views/README.md) shows the
lighter `EmbeddedAgent` integration independently of the extension pack.

| Selected SDK host | Launch from repository root | Additional requirement |
| --- | --- | --- |
| Python | `python3 codingagentlib/examples/two-views/serve.py python` | Python 3.10+ |
| JavaScript/TypeScript SDK | `python3 codingagentlib/examples/two-views/serve.py javascript` | Node 18+; sample is runnable CommonJS JavaScript |
| Native Rust | `python3 codingagentlib/examples/two-views/serve.py rust` | First run `cargo build --locked --manifest-path codingagentlib/rust/Cargo.toml --example two_views` |

Python serves the shared UI and optional provider bridge in every mode. The
selected language's SDK executes its tools. Run one host, then open
`http://127.0.0.1:8765`; use `--port` for another loopback port. Default commands
require no credentials or live model. Set `TWO_VIEWS_MODEL_URL`, `TWO_VIEWS_MODEL`
and optionally `TWO_VIEWS_API_KEY` in the host environment for a JSON-capable
OpenAI-compatible endpoint. Credentials stay out of the page.

### 7.1 Follow an actual edit round trip

Enter `svg_color purple`. The language callback receives an
`codingagentlib/embedded-v1` request with the current identity, step, document context, tool list
and earlier events. A representative response is:

```json
{"sessionId":"CURRENT_ID","step":1,"status":"act","plan":"Change the circle color","action":{"tool":"svg_color","args":{"value":"purple"}}}
```

`CURRENT_ID` and the step are placeholders here; a model must echo the actual
request identity. The SDK checks permissions and calls the registered host tool.
Its `observation` records the tool name, host call ID, success/error and resulting
document state. On the next model turn that observation is available to the
callback, which returns `done` and a summary. The UI then paints the circle.

`rich_text Welcome to the project` takes the same path through a different tool:
it replaces plain paragraph text in the styled document, retaining its heading.
The example does not import or execute arbitrary HTML/SVG. Invalid colors yield
failed observations and malformed demo commands yield a clarification question.

### 7.2 Display and export communication

The bottom panel retains user messages, complete model requests/responses,
public plans/step boundaries, observations and terminal results. **Export trace
JSON** downloads `two-views-trace/v1` with document `state` and all page `events`.
It includes document content. Each Send starts a fresh SDK session with current
view state; reloading the page clears that state and its in-page trace.

Events render after each bounded run returns; this sample does not stream model
tokens. The optional provider can perform two edits plus completion within its
three-step budget. The two-view `observation` protocol differs from the generic
extension-pack demo's typed `tool_result` protocol; do not interchange envelopes.

The portable **Wisper** envelopes (`wisper-conversation/v1` and `/v2`) carry
message content blocks, media references, interactions and optional agent-event
history. V2 adds workspace task records, integrity-only snapshot references and
explicit branch points. JavaScript, Python and Rust SDKs validate and export
session snapshots; imports remain reference data and never restore a run, write
tasks or apply an archived proposal. The suite chat loader also accepts legacy
`suite-conversation/v1` files. See the [Wisper spec](../../specs/WISPER-SPEC.md)
and [SDK reference](../../codingagentlib/SDK.md#wisper-conversation-archives).

```sh
python3 codingagentlib/examples/two-views/verify.py
```

Build the Rust example first. This checks all language hosts through HTTP with
deterministic and mocked-provider callbacks. Real browser verification is a
separate optional container test in `codingagentlib.test_extension_pack`; a live
model endpoint needs its own transport/model verification.

## 8. Qualify an integration before rollout

Start with `node scripts/verify-suite.cjs` and the language-specific gates in
[AGENTS.md](../../AGENTS.md). The suite gate includes protocol and evaluation
fixture checks. The five [evaluation cases](../../evaluations/coding-agent/README.md)
include multi-file CSV aggregation and inspection beyond the first page of a large
JavaScript source file. Replay checks exercise actual tools with deterministic
model replies; run the explicitly opt-in live evaluator to measure a configured
model, keeping provider, fixture hash, budgets and repeated trials visible.

For RabbitHole, run `npm --prefix codingagentlib/vscode run verify`, then use
`VSCODE_EXECUTABLE=/absolute/path/to/code npm --prefix codingagentlib/vscode run test:editor-host`
with an installed Electron executable and a display on Linux. This separate check
uses real editor APIs and native execution in a disposable profile. It does not
bypass or automate user approval dialogs. File-page references such as
`@file:src/catalog.js#page=2` preserve the selected page; invalid pages report an
error. Text previews share a bounded budget, so retrieve omitted source with
native `read_file`/`read_files` tools instead of treating a preview as a full file.

For browser clients, run
`CHROMIUM_PATH=/path/to/chromium node scripts/verify-app-readiness.cjs --report /tmp/app-readiness.json`
with Playwright available through normal Node resolution or `NODE_PATH`. The
runner checks shared capabilities against browser-client fixtures and selected
native review/recovery and import/export paths. Consult the
[current evidence](../../specs/APPS-STATUS-REPORT.md) for actual commands and
coverage; browser checks, editor-host checks, live model quality and external
protocol interoperability remain separate qualification steps.

## SuiteDB vector and graph storage

See the [SuiteDB integration guide](../../codingagentlib/DATABASE.md) for explicit service setup,
SDK usage, app endpoint access, agent edit permissions and native VS Code worker
configuration. Existing app document storage is not automatically migrated.

For the local desktop/server profile, start the relay on `127.0.0.1` with a
private configuration directory, then launch the native editor with
`SUITEDB_ADDRESS=127.0.0.1:8000 code .`. HTTP JSON and MCP share the transactional
store; vector embeddings come from the caller. Startup and operator checks reject
unrelated or incomplete SQLite schemas before accepting the file. The guide
includes a runnable launch command, backup procedure and real-editor smoke test.

## Shared workspace databases in RabbitHole

In VS Code, run **RabbitHole: Configure Shared Database** and select Qdrant,
Weaviate, OpenSearch, Elasticsearch or SurrealDB. For SurrealDB, configure the
same namespace, database, tenant and workspace IDs on collaborating installs.
Use identical tenant and workspace IDs
on installs that should collaborate. **RabbitHole: Migrate Local Data** previews
and copies the supported local workspace, session, project-memory and
Multiplexer state while retaining local files. An immutable journal records
source fingerprints and per-partition progress; interrupted runs need explicit
resume confirmation, and source drift is reported for review. The journal does
not provide a distributed migration lock or atomic cutover. Native single-file `write_file`,
`replace_text`, `apply_edits`, `delete_file`, `restore_file` and single-file
`apply_patch` actions write and read back an immutable database revision before
updating the local editor mirror. RabbitHole checkpoints sessions before model
work and after completed tool actions, reusing committed event pages; a failed
checkpoint pauses the run. Concurrent sibling revisions stop the local write
and remain available for conflict resolution.

This remains an implementation preview. Terminal and external CLI writes reach
the local mirror before synchronization; CLI task worktrees pull before launch
and watch during execution, aborting on a reported database sync failure. These
paths can still leave local bytes after a failure. Multi-file patches are
rejected for single-file transactions, and provider-version, backup/restore and
multi-install concurrency qualification is incomplete. See the [VS Code guide](../../codingagentlib/vscode/README.md#shared-database-for-rabbithole-and-the-agent-multiplexer)
and [storage spec](../../specs/REMOTE-WORKSPACE-STORE-SPEC.md).

## Evidence review and per-tool approvals

See [the feature cookbook](../../codingagentlib/FEATURES.md) for complete Node,
Python and Rust integration choices. `LocalRuntime.run` now forwards independent
judge options; Rust `CoreOptions.result_judge` reviews completion through a host
callback. Reviewer errors fail closed by default, and repeated decision vetoes
pause rather than execute an unapproved proposal.

A deterministic Python approval example uses only a temporary workspace:

```python
import tempfile
from codingagentlib import Runtime
with tempfile.TemporaryDirectory() as workspace:
    runtime = Runtime(workspace, remember_sessions=False,
        tool_approval_config={'tools': {'write_file': {'approval_reviewer': 'paths'}}},
        tool_reviewers={'paths': lambda request: request['args'].get('path') == 'approved.txt'})
    try:
        session = runtime.dispatch({'op': 'start', 'goal': 'Review paths', 'allowEdits': True})
        denied = runtime.dispatch({'op': 'tool', 'session': session['id'], 'callId': 'denied',
            'tool': 'write_file', 'args': {'path': 'blocked.txt', 'content': 'blocked', 'expectedHash': 'missing'}})
        assert denied['ok'] is False
        approved = runtime.dispatch({'op': 'tool', 'session': session['id'], 'callId': 'approved',
            'tool': 'write_file', 'args': {'path': 'approved.txt', 'content': 'reviewed', 'expectedHash': 'missing'}})
        assert approved['ok'] is True
    finally:
        runtime.close()
```

The reviewer only restricts paths: the session still needs edit permission and
the current file revision. These receipts prove dispatch/approval behavior,
not live-model quality. Native tool discovery now retains JSON Schema parameter
types, and MCP forwards them instead of replacing arrays/integers with placeholders.

## VS Code role-group execution

Enable the group toggle, open the role drawer and save enabled roles, approved model
IDs and budgets before starting a run. A group plan can request:

```json
{"tool":"spawn_agents","args":{"tasks":[{"id":"inspect","role":"architect","goal":"Inspect the implementation"},{"id":"implement","role":"implementer","goal":"Apply the reviewed change","dependsOn":["inspect"],"allowEdits":true}]}}
```

The host resolves roles and models; the task cannot choose an endpoint or raise
permissions. Edits additionally require role and parent edit permission. Plan mode
keeps every child read-only. Child sessions return native receipts and tagged progress
without replacing the root session. Dependencies wait for successful completion;
independent successes survive a sibling failure. Parent checks must be rerun after
child edits. Concurrency applies to model requests, while native workspace operations
remain serialized. See [limits and configuration](../../codingagentlib/vscode/README.md#bounded-role-groups).


## Shared-server SuiteDB boundary

For a shared service, use `DatabaseASGI` with a production ASGI server, verified
TLS and a host OAuth verifier that returns exact namespace grants. The ordinary
local suite endpoint remains unchanged. The boundary authorizes all members of
an atomic batch before storage work; MCP remains query-only. In-flight writes may
finish after disconnect, so inspect revisions before retrying. See the runnable
host integration pattern and TLS smoke test in the
[deployment guide](../../codingagentlib/DATABASE.md#authenticated-shared-server-deployment).

For RFC 7662 issuers, `IntrospectionVerifier` supplies verified-HTTPS token
introspection with host client credentials, strict issuer/audience/expiry checks
and explicit scope grants. It is passed as `verify_token` to `DatabaseASGI`; see
[the runnable configuration](../../codingagentlib/DATABASE.md#built-in-oauth-introspection-verifier).
The TLS verification script covers the adapter against a disposable issuer fixture.


VS Code completion judging is configured using `codingagent.judgeMode`
(auto/off/complete/strict) and `codingagent.judgeModel`, or the higher-priority
`codingagent.purposeModels.judge` provider. This gate can reject completion and
request repair; the separate parallel reviewer does not substitute for it.
For shared SuiteDB deployment without custom Python glue, use the
[configuration-based ASGI factory](../../codingagentlib/DATABASE.md#configuration-based-host-factory).


SuiteDB relationship properties can be inspected using `db.edges({source:'a'})` in
JavaScript or `command('edges', ...)` in Python/Rust hosts. Pass `nextCursor` as
`after` with the same filters to page live results. `unlink` removes one exact
source/target/label edge without deleting documents; it requires database write
and agent edit permission. Edge writes have no document-style revision guard.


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

## Optional hosted input models

Use the repository [configuration manager](../CONFIGMANAGER.md) to collect or
restore suite/RabbitHole settings and API keys in one private ZIP. Browser origins
and editor SecretStorage use explicit exchanges; imported settings never launch
an agent, model or workflow. Follow the guide's overwrite, environment activation
and private-storage instructions.

The suite server `/relay/` page configures an explicit server-owned default plus optional
text/image/audio/video/file overrides. Saving does not start inference; model start
is separate. The VS Code Model Hosting view has been removed; configure the editor through its provider command or settings.
Remote profiles/keys remain server-side. See the [server hosting guide](../../server/README.md#optional-lighter-hosting-and-input-model-selection)
and [editor setup](../../codingagentlib/vscode/README.md#server-model-hosting).
Managed Lighter hosts accept text; capable saved profiles may use local or remote
services for other inputs. LFM3 CPU inference is verified with the pinned build in
[Lighter PR #16](https://github.com/BDUG/Lighter/pull/16). The server guide includes
the exact build revision and an opt-in real inference script. Video is a distinct
handoff capability, not a generic file. Smoke requests establish execution, while
model quality and throughput require separate evaluation.

## Local relay and LFM3 startup

From the checkout run `./localrelayinference.sh`, answer the optional backup question,
and, if yes, give the ZIP filename. Leave the terminal open for the owned local relay
and Hugging Face LFM3 CPU host. RabbitHole settings are adapted and verified through
the current installed extension. See [the complete runnable guide and screenshots](../LOCALRELAYINFERENCE.md)
for limits, all parameters, backup/restore and a real short-prompt example. Standalone
SDK hosts still supply a relay model callback; their tool permissions remain explicit.

For local RabbitHole inference, the launcher defaults to 261632 input tokens:
repository guidance and tool schemas can exceed 8192 tokens even for “hello”.
A short startup probe verifies availability, not full editor context capacity.
RabbitHole classifies the relay’s wrapped upstream HTTP status, so an HTTP 400
input rejection is shown without automatic retries or raw provider error bodies.
See [launcher limits and options](../LOCALRELAYINFERENCE.md).

Web browser automation dismisses recognized cookie-consent banners (accepting cookies), welcome dialogs and guest-chat entry controls across all ten editor providers. It also checks consent frames and delayed overlays while waiting for replies. Only visible named controls in recognized interstitials are eligible; conversation controls are excluded. Login, MFA and CAPTCHA still require the user. Local browser fixtures establish interaction behavior, not current live-site compatibility.

For a same-localhost suite browser integration, load
`codingagentlib/vscode/media/web-models.js`, then call
`SuiteWebModels.browserRequest('gemini', [{role:'user', content:'Hello'}], signal,
{sessionId:'my-chat'})`. The required session ID isolates temporary cookies by
chat/provider; cancellation calls the host without retrying the prompt. The
Python server uses `server/web_models.py` and the fixed Node-only
`web-browser-bridge.cjs` entry point. Browser code never imports Playwright or
accesses the provider DOM across origins.

Before submitting, the browser waits briefly for composer hydration. If consent
replaces the editor, it restores the full prompt before attempting submission.
Qwen's first turn in a fresh context waits for its late cookie manager and reload;
later turns reuse consent. Cancellation also interrupts browser startup and
closes a browser that finishes launching after cancellation. No submitted prompt
is automatically resent.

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
