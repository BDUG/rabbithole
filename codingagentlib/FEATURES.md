# Coding-agent feature assessment and new integrations

The [gap ledger](../specs/CODING-AGENT-GAPS.md) distinguishes existing features,
confirmed integration gaps and remaining work. Features implemented in one host
are not automatically available in another. Release qualification remains separate.

## Result judging

JavaScript `LocalRuntime.run` now forwards `resultJudge`, `judgeMode`,
`maxJudgeRetries`, `judgeOnError` and `judgePrecheck` to the ReAct loop. For example:

```js
const {LocalRuntime} = require('./javascript/local.js');
const runtime = new LocalRuntime({workspace: '/absolute/workspace'});
try {
  await runtime.run({
    goal: 'Produce an evidence-reviewed result',
    model: primaryModel,              // host-configured model callback
    resultJudge: independentReviewer,  // separate, host-configured callback
    judgeMode: 'complete',
    judgeOnError: 'fail',
    maxJudgeRetries: 2
  });
} finally { await runtime.close(); }
```

`ReactAgent` exposes equivalent Python ReAct options using snake_case names.
Plain browser embeddings must load `javascript/result-judge.js` before enabling
the optional loop callback. Missing helpers produce an error, never silently turn
review off. No model or paid request is selected without a configured callback.

A missing/invalid verdict, non-boolean criterion or malformed issue is rejected.
Failed criteria or error issues downgrade `pass` to `revise`. Reviewer errors now
**fail closed by default** in Python, JavaScript and VS Code. Explicit
`judgeOnError: 'allow'` / `judge_on_error='allow'` retains the opt-in fallback;
it is labeled `fallback_on_error`, not model verification. Fallback reports omit
raw provider exception details. Repair limits accept integers 0..100.

Caches bind the complete request and candidate, including changed observations,
follow-up instructions and long summaries. Cached values are copied. JavaScript
skips caching keys above 65536 characters to bound retained cache memory. Judge
requests include current follow-ups, full goals and bounded previews of actual
observations, with explicit truncation flags.

Rust's portable `CoreOptions` now has `result_judge`, `judge_mode`,
`judge_on_error`, `max_judge_retries` and `judge_precheck`:

```rust
use codingagentlib::{create_agent, CoreOptions, JudgeMode};
let mut options = CoreOptions::new(primary_model);
options.result_judge = Some(Box::new(independent_reviewer));
options.judge_mode = JudgeMode::Complete;
options.max_judge_retries = 2;
let mut agent = create_agent(options)?;
```

Both callbacks have `FnMut(&serde_json::Value, &CancelHandle) -> Result<Value>`.
Rust supports Auto/Off/Complete on the portable core; Python/JavaScript ReAct also
have Strict intermediate-failure review. Rust judge calls consume `modelCalls`
and respect `responseBytes`; cancellation pauses, persistent veto pauses rather
than bypassing review, and repair feedback is delivered in the next request's
context. Verdict events survive snapshots. Generic portable tools do not infer
filesystem correctness: hosts retain verification/completion policies. Rust's
repair counter is session-event based; starting a fresh session is explicit.

The optional `@tlal/agent-extensions` package includes the judge module/types and
exports `resultJudge`; `@tlal/agent-ui-bindings` includes its controller dependency.
The VS Code build copies the canonical judge into `src/result-judge.cjs` and the
prepackage check rejects a stale helper; installed code no longer depends on a
JavaScript file outside the extension.
Python coding packages retain their declared full `codingagentlib` dependency.

## Cross-runtime guardrails

Portable SDK agents in JavaScript, Python and Rust accept host-defined checks at
the `input`, `model_output`, `tool_call`, `tool_result` and `completion` phases.
Checks only restrict, fail closed for errors or ambiguous results, and record
denials in session events. Built-ins block a bounded set of known destructive
command forms and redact common secret formats and credential-named fields from
provider-facing requests.
VS Code uses the same JavaScript rules for command proposals and also redacts
model traffic and notifications. This is supplementary policy: tool permissions,
allowlists, approvals and verification remain authoritative. See [SDK guardrails](SDK.md#guardrails).

## Tool-specific approval reviewers

Python hosts can now configure the actual execution boundary explicitly:

```python
from pathlib import Path
from codingagentlib import Runtime, load_config_toml

config = load_config_toml(Path('/private/host-policy.toml'))
runtime = Runtime('/absolute/workspace',
    tool_approval_config=config,
    tool_reviewers={'security-lead': host_review_callback})
```

Policy file:

```toml
[tools.write_file]
approval_reviewer = "security-lead"
```

The synchronous host callback receives `{tool, args, reviewer}`. It must return
`True` or `{approved: True}` explicitly. Missing callbacks, errors and ambiguous
truthy values deny execution. Reviewer arguments are copied; reviewers cannot
mutate the tool call. Decisions are audited. Approvals never enable disabled
edits/commands or override revision/spec checks. No workspace config is silently
loaded by the Python runtime. `health()` reports host configuration availability.

VS Code now honors explicit host reviewer denials for file tools in Run mode,
as well as existing per-action terminal review. These are denial audit events,
not terminal approval receipts. Configured policy parsing preserves quoted `#`
characters, rejects duplicates/unsupported syntax and dangerous object keys, and
caps configuration files at 64 KiB. Python 3.11+ uses standard TOML; Python 3.10
fallback and VS Code support the bounded single-line policy subset: dotted tables,
bare/simple quoted keys, quoted strings, JSON-compatible scalar values/arrays.
Unsupported full-TOML constructs require a supported parser rather than guessing.

## Decision gates

Gate mode now requires explicit boolean approval on every action and completion.
A third consecutive rejection pauses/waits with `decision_gate_rejected` in
Python ReAct, JavaScript ReAct/LocalRuntime, Rust portable core and VS Code.
Every Python batched action is reviewed with fresh observations before dispatch;
a veto stops the remaining batch while retaining earlier successful receipts.
A repair limit never skips the configured gate. Assist mode remains advisory.

## Explicit Docker execution

Python `Runtime(..., docker_sandbox=sandbox)` now connects the Docker tool to an
explicitly supplied adapter. Without it the runtime reports a configuration error.
Real Docker execution also requires Docker on the runtime executable allowlist
and session command permission; writable workspace mounts require edit permission.

```python
from codingagentlib import Runtime, DockerSandbox
sandbox = DockerSandbox(workspace, default_image=approved_digest_reference,
                        require_digest=True)
runtime = Runtime(workspace, commands=['docker'], docker_sandbox=sandbox)
# Run from a project subdirectory while keeping the container mount bounded.
result = sandbox.run_task(['-m', 'unittest'], entrypoint='python3',
                          watchdog_seconds=70, cwd='services/api')
```

Only host-approved images/network policies can be selected by a model. No images
are pulled automatically. Execution drops capabilities, uses a non-root UID,
read-only root filesystem, bounded tmpfs, CPU/memory/process limits and a host-
selected workspace mount. `readOnly` controls that mount separately. The adapter
accepts `cwd` as an existing directory inside that workspace and maps it below
`/workspace`; absolute paths outside the workspace, missing directories and
symlink escapes are rejected. The adapter
bounds captured output while draining both pipes, handles deadlines/cancellation,
and forcibly removes its named container when the client task finishes or fails.
Commands follow the approved image's ENTRYPOINT contract; shell strings require
a compatible image with `sh` available.

## Agent fleets and trails

The JavaScript, Python and Rust SDKs provide bounded fleet/pod orchestration,
portable role definitions, and verifiable hash-chained Agent Trails. Each SDK
also offers an opt-in Docker command adapter that mounts the selected workspace
at `/workspace`. VS Code and CLI users can manage saved fleet definitions and
export trails. See the [fleet guide](AGENT-FLEETS.md) for APIs, limits and host
integration details.

The browser workflow-command adapter uses a host-generated task entrypoint
after checking the executable against the server allowlist. Agent and workflow
command routes run that entrypoint as a child of the watchdog. The direct
`docker_run_task` route likewise uses `sh` under the watchdog for its bounded
shell task. Lower-level `DockerSandbox.run_task` calls without a watchdog preserve
the selected image's configured ENTRYPOINT.

The workspace mount is explicitly authorized data, not an automatic secret
scrubber. Use a disposable sanitized workspace for generated or otherwise untrusted
programs. The server verifies watchdog support on one approved local Linux image;
physical host power loss, other platforms, daemon failure and complete RQ-5
qualification remain separate.

To expose this tool through the suite relay, configure one image digest when
starting the server:

```sh
python3 server/server.py --agent-docker-image \
  registry.example/build@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
```

The image must already exist in the local Docker image store; the server checks
for it and the sandbox never pulls it. The option enables `docker_run_task` with
that image, no network and the configured workspace mount.
`--agent-command-isolation docker` also routes one-shot `run_command`,
`run_script`, `nodejs` and `python3` calls through the same digest-pinned image.
The container runs as the relay user's numeric UID, has no inherited host
environment, and receives the configured workspace plus a temporary per-command
mount for managed scripts. Interactive process tools and host Python
environments are removed from discovery and rejected if called directly. Host
mode remains the default. The image must provide `python3`; startup runs a
bounded capability probe and rejects images without it. An in-container watchdog
stops tasks if the relay or Docker client process disappears. This does not by
itself qualify host power loss, other platforms, generated-code quality or the
complete release boundary.

For example, start with both flags and include each executable the image must
provide in the command allowlist:

```sh
python3 server/server.py \
  --agent-docker-image registry.example/build@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  --agent-command-isolation docker \
  --agent-allow-command python3 --agent-allow-command node
```

## Reproduce the focused checks

```sh
python3 -m unittest codingagentlib.test_feature_gaps codingagentlib.test_production_features
node codingagentlib/javascript/local-judge-test.cjs
node codingagentlib/javascript/result-judge-test.cjs
cargo test --locked --no-default-features --manifest-path codingagentlib/rust/Cargo.toml --test result_judge --test core --test beyond_react
node --test codingagentlib/vscode/test/decision-model.test.cjs
CODINGAGENT_HOST_TEST_MODULE=feature-gaps-editor-host.cjs VSCODE_EXECUTABLE=/path/to/code node codingagentlib/vscode/scripts/test-editor-host.cjs
# Opt-in; existing approved digest-pinned image with python3 available:
python3 scripts/verify-agent-sandbox.py --image repository@sha256:YOUR_APPROVED_DIGEST
```

## VS Code role groups

The editor supports bounded `spawn_agents` DAG tasks with fresh native sessions,
host-configured per-role models, permission ceilings and aggregate model/step
budgets. The parent retains native child receipts and must verify delegated file
changes. Cancellation cleans owned interactive processes; uncertain interrupted
receipts pause without replay. Workspace tool operations remain serialized.
See [configuration and limits](vscode/README.md#bounded-role-groups).

```sh
node --test codingagentlib/vscode/test/agent-group.test.cjs
CODINGAGENT_HOST_TEST_MODULE=agent-group-editor-host.cjs VSCODE_EXECUTABLE=/path/to/code node codingagentlib/vscode/scripts/test-editor-host.cjs
```


The editor exposes machine-scoped `judgeMode` and `judgeModel` settings, with
`purposeModels.judge` taking precedence. Canonical judge instruction text is
adapted to the provider request shape. The settings-reader/native-worker host
regression proves configured judge calls, completion rejection and explicit off.


SuiteDB-backed coding tools now inspect relationship properties using bounded
`database_query` `edges` pages and remove individual relationships using
permission-checked `database_write` `unlink`. These operations are available in
Python and native Rust/VS Code runtimes; JavaScript clients provide direct methods.
See [graph API and concurrency limits](DATABASE.md#relationship-inspection-and-removal).


The native SuiteDB HTTP client now accepts valid maximum-size exact-search results
under a bounded 64 MiB response cap. A real service/worker regression reproduces
the former 32 MiB rejection; a separate transport check rejects oversized peers.
