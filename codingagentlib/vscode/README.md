# RabbitHole · Native VS Code extension

New users: [Quick start and essential configuration](https://github.com/BDUG/rabbithole/blob/main/docs/VSCODEGETSTARTED.md) · [feature playbook with screenshots](PLAYBOOK.md).

A standalone VS Code coding agent built on [codingagentlib's native Rust runtime](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/rust/README.md). VS Code's extension host provides JavaScript execution; the platform-specific native worker is bundled in the VSIX. Model requests default to the local suite relay at `http://127.0.0.1:8000/api/chat`; an OpenAI-compatible chat-completions provider or browser web provider can be selected instead.

## Contents

| Need | Go to |
| --- | --- |
| Install and configure the extension | [Build and install](#build-and-install) · [First use](#use) |
| Follow the feature workflows with screenshots | [RabbitHole playbook](PLAYBOOK.md) |
| Use plans, saved sessions and Agent Profiles | [Plan and build](#plan-and-build-prompts) · [Agent Profiles](#agent-harness-profiles) |
| Run without the VS Code UI | [Headless CLI](#headless-cli) · [Ratatui terminal workbench](#ratatui-terminal-workbench) |
| Draft and publish a reviewed change | [Spec-to-draft-PR workflow](#spec-to-draft-pr-workflow) |
| Configure the task board and worktrees | [Agent Multiplexer](#agent-multiplexer-view) · [Worktree setup example](#task-worktree-environment-setup-example) |
| Configure retrieval or shared storage | [RAG Integrations](#rag-integrations-view) · [Shared database](#shared-database-for-rabbithole-and-the-agent-multiplexer) |
| Move a workspace between machines | [Portable workspace archives](#portable-workspace-archives) |
| Set up MCP, Telegram or reusable resources | [Global resources](#global-skills-agents-workflows-and-tools) · [Telegram](#telegram-phone-connection) |
| Review build, verification and support boundaries | [Implementation and checks](#implementation-and-checks) |

## Build and install

Prerequisites for building from source: Node.js 22+, npm and a stable Rust/Cargo toolchain. Use the platform/architecture of the VS Code extension host. A remote SSH/container workspace runs the extension on the remote host, which needs its matching package.

```sh
cd codingagentlib/vscode
npm ci
npm run verify
npm run package -- --target linux-x64
code --install-extension rabbithole-linux-x64-0.30.0.vsix
```

On Windows x64 use `--target win32-x64`; on macOS use `darwin-arm64` or `darwin-x64`. Build on the corresponding OS/architecture; the build script compiles and copies the host worker and bundles the MCP transport helper with its executable shim inside the extension. This is not an automatic cross-compilation pipeline. Set `CARGO` to an absolute Cargo executable if it is not on PATH. No Rust compiler is needed to run an installed VSIX. Packages are local artifacts; the build does not publish to the Marketplace. The `bdug` publisher identifier is metadata, not a claim of Marketplace publication.

The development packaging tool is VSCE 4.x (Node.js 22+). Its scoped `minimatch`
override selects the patched 11.x line; keep the lockfile and archive/ignore-rule
checks together when updating it. These development dependencies are excluded
from the installed extension. `npm audit` describes known dependency advisories,
not a security audit of the extension's own code.

Alternatively choose **Extensions → … → Install from VSIX**. To debug from source, build the worker then launch VS Code with `code --extensionDevelopmentPath=/absolute/path/to/codingagentlib/vscode /absolute/workspace`.

## Use

1. Open and trust a filesystem workspace. For multi-root workspaces, select the root when prompted. Virtual filesystem workspaces and browser-only VS Code are unsupported.
2. The default provider is **Suite relay** at `http://127.0.0.1:8000/api/chat`. Start the suite server and configure its active provider at `/relay`, or run **RabbitHole: Configure Model Provider** to select a different connection. For a direct API, choose **OpenAI-compatible provider** and enter its HTTPS chat-completions endpoint, model and API key. The key is stored in VS Code SecretStorage, separately for each provider origin. A blank key preserves a stored key; an unauthenticated local endpoint may use no key. Loopback HTTP is supported.
3. Open **RabbitHole: Open Chat**, **RabbitHole: Reveal Chat View**, or select the status-bar **RabbitHole** button. Describe a goal. New Build runs default to edits and command execution disabled; enable only the permissions the task needs. Configure `codingagent.allowedCommands` with the exact executable names/paths you trust before enabling commands. A selected Agent Profile may preselect its explicit run defaults. Plan mode remains read-only. If the Chat view was hidden from its view menu, run VS Code's **View: Reset View Locations**, then open RabbitHole again.
4. Choose **Start new run**. Review the workspace, edit permission and actual executable allowlist in VS Code's confirmation dialog. Nothing is sent to the model or edited until you approve. Save dirty files before proceeding. File-tool edits apply directly to disk after approval, and the agent observes the actual result before planning again.
5. Watch the plans, observations and foldable live trace. Questions pause the run; enter your answer and choose **Resume / send follow-up**. Runs pause after 500 steps by default, configurable to 1–500. **Stop** aborts provider requests and signals the native worker even during a command. Approval is requested again on resume, with the saved session's permissions.
6. Select a changed file for its file-tool recovery comparison. Commands/external edits without recovery images show a captured current-file snapshot with a notice; a fabricated baseline is not shown. Review the changes with your normal VS Code/Git tools.
7. Use **Export result ZIP** for files, scripts, observed evidence and logs, including after completion. **Saved sessions** loads a run from private workspace storage. Paused runs can resume after VS Code restarts; completed runs require a new run. In the session manager, choose **Search conversation** to search a saved tool log and inspect matching event previews without resuming it. Use **Branch** on a saved session to create an independent chat and workspace snapshot, then **Restore files** on that branch when you want to return to its saved code state.

## Portable workspace archives

Run **RabbitHole: Export Workspace Archive** to create a checked ZIP of regular workspace files. It excludes Git data, RabbitHole runtime and memory folders, dependency/build directories, common credential directories (`.ssh`, `.aws`, `.azure`), and likely credential files such as `.env`, private keys, service-account files, and names containing a credential, secret or token component. Each included file has a SHA-256 digest in the archive manifest. The export is limited to 5,000 files, 10 MiB per file, 50 MiB expanded and 60 MiB compressed; an oversized workspace file stops export instead of being silently omitted.

Run **RabbitHole: Import Workspace Archive** to inspect a ZIP before applying it. RabbitHole validates the manifest, paths, file sizes and digests, rejects undeclared members and symbolic links, then displays the files that will be merged. Existing files with matching paths are replaced only after explicit confirmation; omitted workspace files are retained. The extension saves a workspace recovery point before writing. Imported files are treated as data and are never executed. Restore the recovery point from the session/workspace snapshot tools if you need to undo an import.

This is a workspace file archive, not the browser suite's client-native document archive. The extension does not attach Google Drive or Wormhole transfer to this command.

### Plan and build prompts

Enter `/plan <task>` in RabbitHole to inspect the workspace and produce a concrete implementation plan. The composer suggests slash commands as you type. Plan mode selects the planner persona and preserves the user's selected edit and command permissions in the session while enforcing both permissions off for every turn. It rejects actions outside its read-only tool set and skips configured verification commands. The plan is returned in the conversation; no implementation or verification is claimed as complete.

Plan mode is saved with the session and remains read-only when resumed. To implement that saved plan, switch the session to Build; VS Code asks for explicit approval bound to the current plan content, then requires the normal Build run confirmation. The saved edit and command permissions remain in force. A changed plan requires a new approval. `/build <task>` starts a new Build run, and `/goal <task>` remains an autonomous Build run with a 500-step budget. `/review [scope]` selects the reviewer persona and runs read-only.

Use `/consortia <task>` when the work benefits from several specialist roles.
RabbitHole uses the roles and model routes saved in the Multi-Agent drawer and
requires the coordinator to launch a group with at least two distinct enabled
roles before it can report completion. The coordinator then reviews the shared
workspace and verification evidence; the workspace review is model-directed,
while successful group receipts and any configured verification gates are
host-checked. The mode is saved with the session, while
the existing run approval, parent and role permission ceilings, group budgets,
and Plan-mode read-only behavior remain in force.

## Agent Harness Profiles

Open the **Agent Profile** Activity Bar view or run **RabbitHole: Open Agent
Profile**. The editor maps preferred ontology terms to aliases (for example,
“work item” and “task”), describes semantic workflow stages and transitions,
records scoped `must` rules and `should` preferences, and selects preferred
skills, workflows, agent personas and tools. These selections add quoted
resource IDs as model guidance; they do not enable or filter resources or grant
capabilities. Actual tools and permissions remain controlled by the active
host and run settings. Save or load a portable `rabbithole-agent-profile/v1`
JSON file. The active profile is stored per workspace and supplies bounded
context to RabbitHole and Agent Multiplexer model turns. Both VS Code views show its name in the workspace header (or `none`), and
headless CLI runs print the selected profile name and ID to stderr. New profiles default new Build runs to edits and commands enabled. These run defaults preselect the normal controls; the start confirmation, command allowlist and approval checks still apply, and Plan mode remains read-only. The [profile examples](examples/agent-profiles/README.md) cover the default harness, a Node.js web game developer, a RAG-backed game target, Python SDK maintenance, multi-agent flow design, browser quality work, and API documentation migrations.

To apply a profile to both the Coding Agent and Agent Multiplexer in VS Code,
save it in the Agent Profile editor; the active workspace profile is included in
their model context. For a single headless run, pass the portable profile file
with `--profile` to either command:

```sh
rabbithole --workspace /path/to/project run \
  --profile ./maintenance.agent-profile.json \
  --goal "Update the SDK documentation"

rabbithole --workspace /path/to/project multiplexer run TASK_ID \
  --expected-revision REV \
  --profile ./team.agent-profile.json
```

The profile contributes validated guidance and preferences. Run defaults only
preselect controls; normal approvals and command allowlists still apply. In
Multiplexer runs, the profile also selects the task worktree storage preference.

In the Agent Profile editor, **Import package…** and **Export package…** support
AGF `.agf.yaml`, APS `.aps.tar.gz`, agentpk `.agent`, OAF `.zip`, and AFPS
`.afps` archives. Both flows let you select profile sections; imports merge the
selected sections and leave the rest of the current draft unchanged. RabbitHole
data that a package schema cannot represent is carried in a profile annotation
or `profile.json` archive entry. Importing ordinary external packages maps
their identity and instructions/description and uses normal defaults for
unsupported sections. Resource IDs do not package skill source code or MCP
connection settings. Packages are inspected as data and are never extracted to
the workspace or executed. See [format examples](../../profiles/agent-formats/README.md)
and the [profile specification](../../specs/AGENT-PROFILE-SPEC.md).

Loading or refreshing a profile asks before replacing unsaved edits. The editor
locks while save, load, refresh or settings operations are pending so edits cannot
change underneath a file dialog or confirmation.

Profiles also select the task worktree storage backend: **Follow workspace
shared database setting** (default), **Keep task data local**, or **Use the
configured shared database**. Database mode requires Shared Database to be
configured and enabled for the workspace. It synchronizes task worktree file
changes and task runtime/session state through the existing per-task partition.
Regular task worktree files include untracked files and `.env` files; remove
secrets from the worktree or choose local storage before approving a run. The
profile contains no database URL or credential. Git worktree directories, refs,
indexes and commits remain local. The task board's storage continues to follow
the workspace Shared Database setting. Use **RabbitHole: Sync Shared
Workspace Now** to publish or reconcile existing task worktree files after
switching to database mode. Local mode keeps automatic task worktree and task
runtime/session writes on this machine; explicit synchronization and local-data
migration remain available.

Agent Resources includes a multi-turn AI chat for creating and refining a
profile from an intent. The bounded, tool-free request receives the chat,
current draft and IDs/names/descriptions for available resources; the extension
validates selected IDs against that catalog. Review and edit the unsaved draft
in Agent Profile, then choose **Activate profile** when it is ready. Saving and
activation are separate actions; loading or saving does not change the active
profile. Selected skills are supplied as
run context within the existing skill limit, and a selected agent is a
preferred default when no task or session agent is already selected. Workflow
and tool selections are model guidance; they do not enable resources or bypass
existing tool, permission or approval checks.

Workflow and constraint text is model guidance, not an executable workflow or a
deterministic policy engine. Resource selections do not enable resources or grant
tools or approvals. The optional **Include current Coding Agent settings** action
captures registered non-secret settings while omitting credentials, edit/command
settings, command allowlists, command approval mode and shared-store settings. Run
defaults are stored separately from this settings snapshot. Loading a profile does
not apply settings; choose **Apply included settings** to review and confirm the
supported User/workspace changes. Profiles are data and are never executed.

The headless CLI can exchange the same portable settings through files:
`profile settings capture PROFILE.json VSCODE-SETTINGS.json --output PROFILE-OUT.json`
captures contributed, non-secret settings from an exported VS Code settings
object, and `profile settings render PROFILE.json --output SETTINGS-OUT.json`
writes only supported profile settings to a new reviewable JSON snippet. These
commands do not modify VS Code settings or copy unrelated preferences.

Saved session conversations can be searched without resuming them:
`sessions search SESSION_ID QUERY [--limit N]` ranks the full retained tool log,
assistant events and conversation messages with the SDK's bounded BM25 search.
Results include source/index references and redacted previews; the default limit
is 10 and the maximum is 100.

Runnable shell launchers accompany every profile example. Build the native CLI
worker once, then launch the chosen example from the repository root with a
goal. Each launcher creates a temporary workspace below the current directory
and leaves it available for inspection. Omit the goal to enter it at the prompt.
`--workspace` without a directory prompts for an existing path; an empty answer
keeps the temporary workspace default:

```sh
(cd codingagentlib/vscode && npm run build:native)
codingagentlib/vscode/examples/agent-profiles/run-default.sh \
  "Inspect the project structure and explain its current checks."
```

Pass `--workspace DIR` before the goal to run against an existing project.

| Profile example | Shell launcher |
| --- | --- |
| Default | [`run-default.sh`](examples/agent-profiles/run-default.sh) |
| Node.js web game developer | [`run-nodejs-web-game-developer.sh`](examples/agent-profiles/run-nodejs-web-game-developer.sh) |
| RAG-backed Node.js game developer | [`run-rag-backed-nodejs-game-developer.sh`](examples/agent-profiles/run-rag-backed-nodejs-game-developer.sh) |
| Python SDK maintainer | [`run-python-sdk-maintainer.sh`](examples/agent-profiles/run-python-sdk-maintainer.sh) |
| Bounded multi-agent flow coordinator | [`run-bounded-multi-agent-flow-coordinator.sh`](examples/agent-profiles/run-bounded-multi-agent-flow-coordinator.sh) |
| Browser quality engineer | [`run-browser-quality-engineer.sh`](examples/agent-profiles/run-browser-quality-engineer.sh) |
| Documentation and API migration engineer | [`run-documentation-api-migration-engineer.sh`](examples/agent-profiles/run-documentation-api-migration-engineer.sh) |
| Complete Qdrant-backed game target | [`run-rag-target.sh`](examples/agent-profiles/rag-backed-game-target/run-rag-target.sh) |

Profile launchers ask for a goal when omitted and ask whether to use their
default command settings and edit allowance. You can replace the command
allowlist or enter `none` to disable commands.
`RABBITHOLE_EXAMPLE_ALLOWED_COMMANDS` supplies the
initial allowlist shown by the prompt, and the CLI still shows its normal run
approval. See the [profile example guide](examples/agent-profiles/README.md)
for resource setup and the RAG demo prerequisites. The shared launcher logic is
in [`run-profile-example.sh`](examples/agent-profiles/run-profile-example.sh).

### Headless CLI

RabbitHole's headless CLI uses the same native Rust worker, controller, provider
adapter, tool receipts, guardrails and session store without loading VS Code or a
webview for built-in Coding Agent runs. Detached external CLI tasks use the same
Multiplexer supervisor as the extension and do not start a native worker or
model provider. From a source checkout, build the platform worker and run a
built-in CLI session:

```sh
cd codingagentlib/vscode
npm run build:native
node src/cli.cjs --workspace /path/to/project run --goal "Explain the current test failures"
```

Durable workflow launchers may pass `--new-session-id ID` on a new `run` to bind
their stable workflow/task identity to the native session. IDs are restricted to
1–128 filename-safe ASCII characters and collisions fail instead of replacing a
saved session. Use the returned `sessionId` for later `resume` commands; this
option does not provide workflow-engine retry or checkpoint semantics.

Use `npm run cli -- --help` for the command list, `--help=profiles` for profile
commands and examples, and `--help=all` for the complete option reference.
`npm link` from this directory installs the `rabbithole` executable for the
current Node environment. A packaged
VSIX includes the host files and native worker, so the same entry point can be
run with Node from its installed extension directory. Node.js 18+ is required;
the binary must match the host OS and architecture.

For host-supplied desktop control, `run` and `resume` accept
`--desktop-adapter PATH` pointing to an explicitly trusted CommonJS module that
exports `createDesktopDriver({workspace, sessionId})` and returns
`capture(request, {signal})`, `execute(request, {signal})`, and optional
`close()` callbacks. The adapter module runs with the CLI process's full OS
privileges. Select `desktop_capture_screen` and `desktop_action` with
`--tool-name` (the adapter adds both names when no tool restriction is
supplied); Plan mode is rejected. Each capture and input action prompts
separately, including when `--yes` is set. Capture metadata is retained in tool
history; pixels are attached only when the route includes `image` in
`--input-modalities`. Text-only adapters may return an optional bounded
`description` such as OCR text. A simulated adapter is available at
`codingagentlib/examples/desktop-cli-adapter.cjs`; it does not observe or control
the real desktop.

In VS Code, set `codingagent.desktopAdapterPath` to an absolute, machine-scoped
path for the same trusted CommonJS driver contract. The extension loads it only
after workspace trust is established and only for a single-agent Build run
outside the Multiplexer. The CLI rejects multi-agent combinations before
loading the module.
Every screenshot and input receives a separate modal approval; screenshots are
attached only when the active provider route declares image input. The setting
is included in the existing manifest-derived ConfigManager settings exchange.

For host-authored agent tools, `run` and `resume` also accept
`--host-tool-adapter PATH`. The trusted CommonJS module exports
`createHostToolAdapter({workspace})`, which returns a JavaScript SDK
`hostTools.createHostToolAdapter(...)` instance. VS Code uses the machine-scoped
`codingagent.hostToolAdapterPath` setting. Adapter definitions are namespaced,
schema-checked and capped; every invocation shows redacted arguments and needs
a fresh approval, including with CLI `--yes`. These adapters are limited to
single-agent Build runs, execute with host process privileges, and their
callbacks are never stored in session/profile data. Each session stores the
adapter ID plus hashes of the eagerly loaded CommonJS dependency graph (bounded to 256 files and 32 MiB) and advertised catalog;
resume requires the same adapter binding before model work. Configure the
same machine setting again in VS Code, or pass `--host-tool-adapter PATH` again
to CLI `resume`. A missing or changed adapter fails closed. Imported modules
remain trusted host code. Lazy CommonJS requires and dynamic imports are not
included, so adapter modules should load their callback dependencies eagerly.
Each adapter `execute(name, args, context)` callback also receives the current
turn number as `context.step` and a JSON copy of the editor context sent to the
model as `context.context` (null when unavailable). Treat this snapshot as
untrusted reference data; it does not grant permissions or prove that the
workspace is unchanged. The callback can compare its own live revision before
acting.
The adapter may provide an async `dispose({adapterId})` callback. Its returned
SDK adapter exposes idempotent `close()`; VS Code calls it when the run ends
and the CLI calls it when the host closes. Disposal failure is reported as a
cleanup warning and does not skip worker shutdown.

Use `node src/cli.cjs safety scan FILE` to scan a workspace file, or pipe text
to `node src/cli.cjs safety scan --stdin --filename snippet.css` to scan input
without writing a temporary file. Stdin scans are limited to 4 MiB; the optional
filename selects the artifact format checks. **RabbitHole: Scan Untrusted
Content** also scans the editor selection or pasted text. Findings are advisory;
text marker checks honor UTF-8/UTF-16/UTF-32 byte-order marks and fall back to
Windows-1252 only when a BOM-less sample is invalid UTF-8; they also decode
signature-marked UTF-7. They check
RTF for embedded objects and DDE fields, selected CSV/TSV formula payloads, YAML object-construction tags, XML external entities/includes, and ODF Basic/Scripts archive paths. XML marker checks ignore comments, CDATA sections, and processing instructions. These remain bounded heuristics; scans do not unpack archives or fully parse formats, and no-match does not establish safety.

Successful native tool results also receive automatic advisory injection triage
over the redacted 12 KiB model-history preview. A marker adds
`untrustedContentScan` metadata to the observation; it does not block the
result or change permissions. Results beyond the preview limit are only scanned
through that bounded prefix.

When a Build run has command permission and an allowlist, the model may start a
confirmed background command, inspect its bounded stdout/stderr by byte offset,
or request cancellation. `--yes` does not approve background launches. Jobs are
session-scoped and use a detached supervisor with bounded private state across
normal host restarts; an uncertain receipt requires reconciliation before
retry. Command-sandbox runs do not expose this host-process tool set.

Provider usage receipts are stored under the selected global storage root.
VS Code's **RabbitHole: Show Provider Usage** reports the last 30 days across
windows for that installation. Built-in CLI runs append to the ledger when
`--global-storage` (or `RABBITHOLE_GLOBAL_STORAGE`) points to the same
`globalStorageUri` directory; `rabbithole usage report --global-storage PATH`
prints the same report. Receipts retain only model/role identifiers, outcome,
duration and provider-reported token counts. Add exact model IDs and current
input/output rates per million tokens to the machine-scoped
`codingagent.usagePriceSchedule` setting to see estimates in VS Code. CLI accepts
the same mapping in a JSON file with `--price-schedule FILE`, for example:

```json
{"provider/model-id":{"currency":"USD","inputPerMillion":2.5,"outputPerMillion":10,"cachedInputPerMillion":0.25,"cacheCreationInputPerMillion":3}}
```

Provider-reported cache read and cache creation counts are included when
available; the report shows cache hit rate only over input tokens from calls
that reported cache-read usage. Optional `cachedInputPerMillion` and
`cacheCreationInputPerMillion` rates override the regular input rate for those
token classes. Rates are caller-supplied estimates; provider billing rules,
taxes and other charges may differ. Missing cache counts are unknown, not zero.
Models without complete base rates are listed as unpriced. No prompt or response
text is stored. The same report compares provider-reported cache hit rates over
the latest and preceding seven-day windows for each model. It flags a *possible*
collapse only with at least 1,000 eligible input tokens in each window, a prior
hit rate of at least 50%, and a drop of 30 percentage points or more. Missing
cache counts are excluded; the signal does not diagnose why the provider cache
changed.

## Session wakeups

Build sessions can schedule a confirmed one-shot reminder with
`schedule_session_wakeup`, list it with `list_session_wakeups`, and cancel a
pending reminder with `cancel_session_wakeup`. The native session event store
retains schedules, claims and notification receipts. The extension restores
pending timers when it opens that workspace's worker. When one becomes due, it
shows an **Open saved session** notification; this does not resume a run. Review
the saved transcript and explicitly choose Resume to start work under its saved
permissions. Wakeup reasons are untrusted text. Each session may retain at most
32 pending wakeups and one extension host at most 256.
Schedule, claim and cancel transitions are serialized per wakeup inside one
host process. The native worker also takes an exclusive workspace lock, so a
second native worker for the same workspace cannot concurrently mutate its
session store; the second host reports that the workspace is already open and
must be retried after the active host releases the lock.

The CLI lists saved wakeups with `rabbithole sessions wakeups [SESSION_ID]` and
watches them in the foreground with `rabbithole sessions watch [SESSION_ID]`.
The watcher reports a due reminder and exits after all selected pending timers
are claimed; it never starts a model run. Keep the watcher process running while
waiting for a future reminder.

Portable agent fleet definitions can be managed with `rabbithole fleet
list|show|activate|deactivate|import|export|delete`. The default `--scope workspace` uses
`.rabbithole/agent-fleets/` in the selected project. Add `--scope global` and
`--global-storage PATH` (or set `RABBITHOLE_GLOBAL_STORAGE`) to manage reusable
definitions from RabbitHole global storage; launch one with `run --fleet ID
--fleet-scope global`. Use `fleet activate ID` to select the workspace fleet
used by later `run --multi-agent` commands that do not provide `--fleet` or
`--multi-agent-config`; use `fleet deactivate` to clear that default. VS Code's **RabbitHole: Manage Agent Fleets** command
offers the same workspace/global choice; activating a workspace fleet also
updates the CLI default. Global activation applies to the current VS Code
workspace session and does not change the workspace CLI default.

## Isolated Docker agent

VS Code's **RabbitHole: Run Isolated Docker Agent** command is gated by the
machine setting `codingagent.allowDockerAgent` (off by default), then asks for
the image, executable and literal argument array and requires a separate
per-launch confirmation. Use a digest-pinned image already present locally;
RabbitHole does not pull it. The CLI has the equivalent
`rabbithole --workspace PATH isolated-agent IMAGE@sha256:DIGEST COMMAND [ARG…]`
entry point. Both mount only the selected workspace at `/workspace`, disable
networking, run non-root with resource limits and a read-only container root,
and leave the workspace writable. The command is passed directly without a
shell by the runtime. Workspace edits and deletions remain possible.

The starter Dockerfile and example JSON are in
[`examples/docker-agent/`](examples/docker-agent/README.md). Review and pin its
base image, customize dependencies as needed, and pin the resulting image
digest before use. No provider credentials or Docker socket are passed into
the container.

For `multiplexer run`, queues, schedules and `multiplexer factory run`, pass
`--profile PATH` to select task worktree storage. `inherit` uses the CLI Shared
Database when configured and otherwise keeps task files and runtime/session
state local; `local` skips those task mirrors; `database` requires a configured
Shared Database. Configure that database with `rabbithole shared configure`;
`--shared-storage PATH` or `RABBITHOLE_SHARED_STORAGE` selects a non-default
private CLI configuration directory. Built-in tasks checkpoint changed files
and runtime state after each action. External CLI tasks sync after the process
exits. Conflicts pause the task for review. Git worktree metadata remains local.

After the native build, open the interactive workbench with
`npm run cli -- --workspace /path/to/project tui` or
`rabbithole --workspace /path/to/project tui`. `npm run build:native` builds the
platform-matched worker and Ratatui executable; the TUI is included in VSIX
packages and is launched by the CLI command.

### Ratatui terminal workbench

The optional Rust `rabbithole-tui` frontend presents the extension's six webview
areas in a keyboard-driven terminal: RabbitHole, Agent Resources, Workflow
Designer, Agent Profile, Agent Multiplexer and RAG Integrations. It delegates
operations to the headless CLI, and restores normal terminal input before
launching it so the existing permission and per-action review prompts remain
available.

From the repository root, run:

```sh
cargo run --manifest-path codingagentlib/rust/Cargo.toml \
  --features tui --bin rabbithole-tui -- --workspace /path/to/project
```

It requires Rust/Cargo and Node.js 18+. Use `--cli PATH` or `RABBITHOLE_CLI` if
the CLI is outside the checkout, and `--node EXECUTABLE` or `RABBITHOLE_NODE`
to select the Node runtime. The `:` command entry accepts any existing CLI
command; its arguments are tokenized and passed directly without shell
expansion. This frontend covers operations supported by the CLI. VS Code-only
context such as unsaved buffers and live diagnostics still needs an explicit
CLI context file.

The CLI defaults to Build mode with edits and commands off when no profile is
selected. A selected profile can preselect its run defaults for a new Build run.
The run approval summary still displays the effective permissions, and ordinary
confirmation is required in a terminal or can be supplied with `--yes`. Without
profile defaults, enable writes with `--allow-edits`. Commands also require one or
more exact `--allow-command` values; the `--allow-commands` flag remains required
when no selected profile enables command execution. Those commands run with the current OS
account's permissions and are not sandboxed. Per-action command review prompts
for each direct command and fails closed without a terminal, even when the run
summary was confirmed with `--yes`.

Resuming a saved Plan session keeps Plan mode unless `--mode build` is supplied.
That transition requires a separate confirmation bound to the saved plan content;
the normal run approval still follows, and saved permissions cannot be widened.
For example: `rabbithole --workspace PATH --mode build resume SESSION_ID`.

`run --goal` also accepts the editor's run-focused slash prompts: `/goal TASK`,
`/plan TASK`, `/build TASK`, `/review [SCOPE]` and `/agents PERSONA TASK`.
Plan and Review reject conflicting write permissions and run read-only; Review
selects the `reviewer` persona. Other editor actions have CLI subcommands such
as `agents list`, `snapshot`, `sessions`, `export` and `tools`. `sessions delete
SESSION_ID` removes a saved conversation after displaying its redacted summary;
confirm in the terminal or pass `--yes`. A running session cannot be deleted.
`sessions search SESSION_ID QUERY [--limit N]` searches saved event and tool logs
without resuming the session; results contain bounded redacted previews.
`changes SESSION_ID` reads the native worker's session-specific changed-file
receipt for an existing saved session. Within these slash prompts, `@file:`,
`@skill:`, `@agent:` and `@memory:` resolve from local
files/resources and the CLI's project-memory store; memory lookup requires
`--global-storage` or `RABBITHOLE_GLOBAL_STORAGE`. `@selection`, `@problems` and
`@symbols`, `@references`, `@definition`, `@typeDefinition` and
`@implementation` use selected text, diagnostics, the active document's
language-server outline, references and definition locations at the active
cursor supplied in `--editor-context-file`.
`@changes` summarizes current workspace Git status, including untracked paths;
when resuming, it also includes up to 40 paths from that session's native
changed-file receipt. Receipts contain path/status/hash metadata, not contents;
inspect current files before acting. Workspace Git status does not include
unsaved editor buffers.
`@workspace` adds a bounded top-level name/type inventory without reading file
contents, private state directories or symlink targets. Both are untrusted
reference context. Use `--workspace` to choose the project and `--attach` for
specific files.
The VS Code chat composer resolves the corresponding `@selection`, `@problems`,
language-server location, `@changes` and `@workspace` mentions from the active
editor and workspace. `@buffer` attaches the active in-memory document;
`@buffers` asks you to choose up to four open dirty files.

During a built-in `run`, `resume` or Multiplexer task, the CLI prints its process
ID. Send `SIGUSR1` on POSIX or `SIGBREAK` on Windows to request a pause after
the active action; its result is retained and the session returns in `paused`
state. `SIGINT` (Ctrl+C) and `SIGTERM` interrupt the run. To request a pause
from another CLI process or the Telegram bridge, use
`multiplexer pause TASK_ID --expected-revision REVISION`. It verifies the
headless run lease's process identity and works when that CLI process owns one
built-in task; use the original terminal's signal for a parallel built-in batch.
This does not pause an external CLI process; use `multiplexer stop` to stop it.

Use repeatable `--tool-name NAME` options to restrict one run to selected
host-available tools. Selected `browser_*` tools require global storage and
approval in the local terminal for every action; `--yes` does not approve
browser actions. Without a tool selection, the run can use all enabled native
tools and any separately selected MCP tools.

The VS Code native Rust agent exposes the same staged operation as
`discover_tools`. For staged inspection of its current native-tool catalogue,
the CLI offers `rabbithole tools groups`, `rabbithole tools group GROUP_ID`,
`rabbithole tools search QUERY`, and `rabbithole tools show TOOL_NAME`.
Definition pages accept `--offset N --limit N` (limit 1–20). The SDK's
`discover_tools` operation accepts `listGroups:true`, a returned `group` ID,
focused queries, or exact names. Groups describe tool purpose and do not enable
tools or change run permissions.

Use repeatable `--disable-agent NAME`, `--disable-skill NAME` and
`--disable-tool NAME` options to exclude resources for one run or resume. These
overrides narrow the current invocation. Use `--enable-agent NAME`,
`--enable-skill NAME` and `--enable-tool NAME` to override a matching global
disable for that run or resume. Both forms are shown in the approval summary;
they do not edit the global resource library or persist to the session.
Browser tools still require explicit `--tool-name` selection, and enabled MCP
tools still require their connection through `--mcp`.

Manage saved-session resource switches with `resources session list SESSION_ID`,
`resources session set SESSION_ID skills|agents|tools NAME on|off`, and
`resources session agent SESSION_ID NAME|auto`. These actions require local
confirmation unless `--yes` is supplied and append a resource-policy event to
the native session. The policy applies on later direct CLI resumes, built-in
Multiplexer task resumes, and Telegram resumes of that session. A one-run
`--enable-*` option can override the matching saved disable. Resource switches
only filter context or tools; they do not grant permissions. Completed or
running sessions and sessions with a pending model turn cannot be changed.
VS Code's separate workspace-state resource switches are not migrated into the
CLI session policy.

Manage saved browser-flow templates with `browser-flows list`,
`browser-flows export --output FLOWS.json`, and
`browser-flows import --input FLOWS.json [--workspace-index N]`. The commands
use the CLI flow directory under `--global-storage` (or
`RABBITHOLE_GLOBAL_STORAGE`). Export writes a new archive file. Import validates
the bounded versioned archive, merges flows without deleting existing ones,
skips identical IDs, and asks before adding flows; a conflicting ID is rejected
until the conflict is resolved. These flow templates contain no saved typed
values and reject URLs with credentials, query strings or fragments.

Edit a native visual workflow without a webview by applying a bounded JSON
operation file. First run `workflows list` and use the matching workflow's
`sha256`; edits require an explicit `--scope project|global` and that reviewed
hash. Project edits apply to native JSON workflow files, while global edits use
`--global-storage` or `RABBITHOLE_GLOBAL_STORAGE`:

```sh
rabbithole --workspace /path/to/project workflows list
rabbithole --workspace /path/to/project workflows edit deploy \
  workflow-edits.json --scope project --expected-hash SHA256_FROM_LIST
```

The edit file is a JSON object with an `operations` array (1–100 operations).
Supported operations are `set` for workflow name/description/inputs, `add`,
`update`, `duplicate`, `remove`, `connect`, `disconnect`, and `move` for nodes
and dependency edges. `add` and `update` accept only the native node fields
`label`, `kind`, `ref`, `args`, `dependsOn`, `onFailure`, `timeoutMs` and
`condition`; `update` also accepts an explicit `timeoutMs: null` to clear the
timeout. Each operation has an `op` field; other fields are specific to its
operation, such as `{"op":"connect","from":"plan","to":"review"}` or
`{"op":"update","id":"plan","patch":{"label":"Plan changes"}}`.
The CLI validates the final dependency graph and saves it in
`suite-tool-workflow/v2`. The edit file is inert data: this command does not run
the workflow. A local confirmation is required unless `--yes` is supplied, and
the reviewed content hash prevents overwriting a workflow changed since it was
listed.

Edit an n8n graph with `workflows edit-n8n ID OPERATIONS.json` using the same
listed hash, explicit scope and local confirmation. Operations can change the
workflow name/description, add/update/remove nodes, add/remove individual
connections, or replace the complete connection map. Node additions use full
n8n node objects; connections specify source/output type and index, plus target
node/input type and index, so branch and typed-port connections stay explicit.
Node parameter updates replace the complete parameters object, matching the
designer's JSON inspector.
For example:

```json
{
  "operations": [
    { "op": "update-node", "name": "Notify", "patch": { "parameters": { "message": "Ready" } } },
    { "op": "connection.add", "from": "Trigger", "outputType": "main", "outputIndex": 0, "to": "Notify", "inputType": "main", "inputIndex": 0 }
  ]
}
```

Edits preserve other n8n workflow data and remain local JSON changes; they do
not publish or execute the workflow. Graph presentation remains in the editor.

New runs can opt into bounded role delegation with `--multi-agent`. It enables
the built-in architect, implementer, tester, reviewer and optimizer roles, with
at most three concurrent children, 500 delegated model calls and 60 child steps
per run. A child needs the task request, role permission and parent permission
for edits or commands; Plan mode keeps children read-only. The team policy is
recorded in the session, so resume uses the saved roles and budgets. Role models
use the existing Plan, review and Judge routes where configured and the primary
route otherwise. Project rules, selected skills and Agent Profile instructions
are passed to children as reference context, with the assigned role supplying
the child persona. The run approval summary displays whether team delegation is
enabled.

For new runs, `--multi-agent-config roles.json` supplies custom pods and role
prompts, model IDs, permission ceilings and team budgets without writing CLI settings.
The file is limited to 64 KiB and 16 roles; a top-level run also requires
`--multi-agent`. For a new built-in Multiplexer task or all-built-in task batch,
pass the same file when each task has delegation enabled, or set `enabled: true`
in the file to enable it for that invocation. Batch configuration is rejected
when it includes external CLI tasks or saved-session resumes. Each task approval
shows the selected roles, prompts, model IDs, permission ceilings and budgets.
Resumed sessions use the role policy saved with the session. For example:

```json
{
  "maxConcurrency": 2,
  "maxModelCalls": 80,
  "maxChildSteps": 30,
  "pods": [
    { "id": "discovery", "title": "Discovery pod", "enabled": true },
    { "id": "delivery", "title": "Delivery pod", "enabled": true }
  ],
  "roles": [
    { "id": "planner", "podId": "discovery", "title": "Planner", "enabled": true, "model": "", "instructions": "Map the work into small independent tasks.", "allowEdits": false, "allowCommands": false },
    { "id": "implementer", "podId": "delivery", "title": "Implementer", "enabled": true, "model": "", "instructions": "Implement the assigned change.", "allowEdits": true, "allowCommands": false }
  ]
}
```

In VS Code, open **Multi-Agent Group Roles & Pods** to add and enable pods,
assign roles to pods, and save the workspace policy. Delegated tasks specify a
role; the host checks any explicit pod assignment against that role. Pod
membership groups lifecycle and reporting, while concurrency and all existing
permission ceilings still apply. The CLI uses the same pod and role contract in
its reviewed `--multi-agent-config` file.

The paired Telegram bridge can also run outside VS Code. Keep the bot token in
an environment variable and start the foreground service from a terminal:

```sh
export RABBITHOLE_TELEGRAM_BOT_TOKEN="..."
rabbithole --workspace /path/to/project --telegram-storage ~/.config/rabbithole-cli/telegram \
  --transport openai --endpoint https://api.example.test/v1/chat/completions \
  --model example-model --allow-edits telegram serve
```

The CLI prints a one-time pairing code; send `/pair CODE` to the bot from a
private chat. The token is read from the environment and never written to the
CLI state directory. Pairing and polling offsets are stored in that private
directory. `/run` and `/resume` requests always require approval in the local
terminal; `--yes` does not approve phone requests. Tool, browser and MCP actions
still use their own local review checks. The CLI bot supports `/task <id> status`
and `/task <id> stop`; stopping an active CLI task requires local terminal
approval. Task pause is not available from this bot. Without an interactive
terminal, remote run/resume and task-stop requests fail closed, while status,
sessions, run pause/stop, and task status remain available. Keep the process
running for the bot to remain connected; it does not schedule work while
stopped. Only one CLI poller can use a storage directory at a time; a second
`telegram serve` exits with an error. `telegram status` reports whether a
poller is running, pairing state, and whether the configured token environment
variable is set, without printing the token. `telegram disconnect` gracefully
stops that poller before clearing the paired chat and polling offset; it leaves
the token in the environment.

```sh
rabbithole --telegram-storage ~/.config/rabbithole-cli/telegram telegram status
rabbithole --telegram-storage ~/.config/rabbithole-cli/telegram telegram disconnect
```

CLI pairing data is separate from VS Code SecretStorage and is not included in
configuration archives.

```sh
export OPENAI_API_KEY="..."
rabbithole --workspace /path/to/project run --transport openai \
  --endpoint https://api.example.test/v1/chat/completions --model example-model \
  --allow-edits --allow-commands --allow-command npm \
  --goal "Implement the requested change"

rabbithole --workspace /path/to/project run --multi-agent --allow-edits \
  --goal "Implement the requested change with a bounded role group"

rabbithole --workspace /path/to/project --shared-storage ~/.config/rabbithole/shared \
  multiplexer run TASK_ID --expected-revision REV --profile ./team.agent-profile.json

rabbithole --workspace /path/to/project --global-storage /path/to/globalStorage/bdug.rabbithole \
  run --project-memory --goal "Continue the project's documented migration"

rabbithole --workspace /path/to/project run --tool-name read_file \
  --tool-name browser_navigate --global-storage ~/.config/rabbithole \
  --goal "Inspect the project documentation site"

rabbithole --workspace /path/to/project sessions
rabbithole --workspace /path/to/project show SESSION_ID --limit 40
rabbithole --workspace /path/to/project context SESSION_ID
rabbithole --workspace /path/to/project output SESSION_ID
rabbithole --workspace /path/to/project output SESSION_ID JOB_ID --stream stderr --offset 12000
rabbithole --workspace /path/to/project review SESSION_ID
rabbithole --workspace /path/to/project review SESSION_ID --diagnostics-file .codex/editor-context.json
rabbithole --workspace /path/to/project followups SESSION_ID
rabbithole --workspace /path/to/project followups SESSION_ID --include-pull-request
rabbithole --workspace /path/to/project resume SESSION_ID --follow-up "Continue after reviewing the receipts"
rabbithole --workspace /path/to/project export SESSION_ID --output session.json
rabbithole --workspace /path/to/project trail SESSION_ID --output agent-trail.json
rabbithole --workspace /path/to/project trail verify agent-trail.json
rabbithole --workspace /path/to/project isolated-agent registry.example/agent@sha256:DIGEST /usr/local/bin/agent --arguments-file args.json
rabbithole --workspace /path/to/project package SESSION_ID --output result.zip
rabbithole --workspace /path/to/project tools
rabbithole --workspace /path/to/project tool new read_file '{"path":"README.md"}'
rabbithole --workspace /path/to/project tool new tool_list '{}'
rabbithole --workspace /path/to/project tool new tool_read '{"id":"format-check"}'
rabbithole --workspace /path/to/project tool new tool_save --arguments-file reusable-tool.json --allow-edits
rabbithole --workspace /path/to/project tool new tool_run --arguments-file reusable-tool-input.json --allow-commands --allow-command python3
rabbithole --workspace /path/to/project agents list
rabbithole --workspace /path/to/project skills list
rabbithole --workspace /path/to/project workflows list
rabbithole --workspace /path/to/project workflows prompt my-workflow
rabbithole --workspace /path/to/project workflows export my-n8n-workflow --output my-n8n-workflow.json
rabbithole --workspace /path/to/project workflows run-relay my-workflow --input workflow-inputs.json
rabbithole --workspace /path/to/project --mcp-storage ~/.config/rabbithole/mcp --mcp CONNECTION_ID --allow-commands workflows run my-workflow --input workflow-inputs.json
rabbithole --workspace /path/to/project workflows publish-n8n my-n8n-workflow --n8n-api-base https://example.app.n8n.cloud/api/v1
rabbithole --workspace /path/to/project run --disable-tool delete_file --disable-skill risky-automation --goal "Review the changes"
rabbithole --workspace /path/to/project profile validate team.agent-profile.json
rabbithole --workspace /path/to/project profile new maintenance "Repository maintenance" --output maintenance.agent-profile.json
rabbithole --workspace /path/to/project profile edit maintenance.agent-profile.json maintenance-patch.json --output maintenance-v2.agent-profile.json
rabbithole --workspace /path/to/project profile draft --goal "A profile for repository maintenance" --output maintenance.agent-profile.json
rabbithole --workspace /path/to/project profile draft --goal "A profile for repository maintenance" --research-model purpose-model
rabbithole specification draft --input specification-request.json --output draft-spec.md
rabbithole --workspace /path/to/project run --profile maintenance.agent-profile.json --attach docs/architecture.pdf --goal "Summarize this design"
rabbithole --workspace /path/to/project run --editor-context-file editor-context.json --goal "Review the open file and current diagnostics"
rabbithole --global-storage /path/to/globalStorage/bdug.rabbithole resources list
rabbithole --global-storage /path/to/globalStorage/bdug.rabbithole resources sources discover mcp-official-registry --query "search terms"
rabbithole mcp presets
rabbithole --mcp-storage ~/.config/rabbithole/mcp mcp connect-preset localstack
rabbithole --mcp-storage ~/.config/rabbithole/mcp mcp connect private-mcp.json
rabbithole --mcp-storage ~/.config/rabbithole/mcp mcp list
rabbithole --mcp-storage ~/.config/rabbithole/mcp mcp tools CONNECTION_ID
rabbithole --mcp-storage ~/.config/rabbithole/mcp run --mcp CONNECTION_ID --allow-commands --allow-edits --goal "Use the approved project tools"
rabbithole --rag-storage ~/.config/rabbithole/rag rag profiles save rag-profile.json
rabbithole --rag-storage ~/.config/rabbithole/rag rag profiles activate qdrant
rabbithole --rag-storage ~/.config/rabbithole/rag rag tool on
rabbithole --workspace /path/to/project rag sources add docs
rabbithole --workspace /path/to/project rag sources propose --output chunk-plans.json
rabbithole --workspace /path/to/project rag sources propose --relay-worker --output chunk-plans.json
rabbithole --workspace /path/to/project rag targets set qdrant
rabbithole --workspace /path/to/project rag index staged --plans-file chunk-plans.json
rabbithole --workspace /path/to/project run --rag --goal "Use the configured knowledge base"
rabbithole --shared-storage ~/.config/rabbithole-cli/shared shared configure --input shared-store.json
rabbithole --shared-storage ~/.config/rabbithole-cli/shared shared connect
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared migrate-files
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared sync
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared conflicts
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared board migrate
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared board status
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared board import --expected-revision SHARED_REVISION --expected-local-revision LOCAL_REVISION
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared board publish --expected-revision SHARED_BASE_REVISION --expected-local-revision LOCAL_REVISION
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared sessions migrate
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared sessions status
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared sessions import SESSION_ID
rabbithole --shared-storage ~/.config/rabbithole-cli/shared --workspace /path/to/project shared sessions publish SESSION_ID --expected-revision REVISION
rabbithole --workspace /path/to/project run --handoff-mode auto \
  --continuation-endpoint https://api.example.test/v1/chat/completions \
  --continuation-model stronger-model --detector-model readiness-model \
  --goal "Implement and verify the requested change"
rabbithole --workspace /path/to/project snapshot create --label "Before refactor"
rabbithole --workspace /path/to/project snapshot list
rabbithole --workspace /path/to/project memory search --project product --query "deployment decision"
rabbithole --global-storage /path/to/globalStorage/bdug.rabbithole --workspace /path/to/project memory list --project product
rabbithole --workspace /path/to/project knowledge refresh --project product
rabbithole --workspace /path/to/project knowledge export --project product --output graph.json
rabbithole --workspace /path/to/project knowledge query --project product --query "worker lifecycle"
rabbithole --workspace /path/to/project knowledge annotate --project product --node-id NODE_ID --text "Review this module" --expected-revision GRAPH_REVISION
rabbithole --workspace /path/to/project scripts write new task.py --input task.py --expected-hash missing --allow-edits --allow-commands --allow-command python3
rabbithole --workspace /path/to/project scripts list SESSION_ID
rabbithole --workspace /path/to/project scripts run SESSION_ID task.py --interpreter python3 --allow-command python3
rabbithole --workspace /path/to/project multiplexer list
rabbithole --workspace /path/to/project multiplexer plan --goal "Split this migration into reviewable tasks" --output team-plan.json --template-file team-template.json
rabbithole --workspace /path/to/project multiplexer flow import --input team-plan.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer resolve TASK_ID --text "What should I check next?" --yes
rabbithole --workspace /path/to/project multiplexer tracker sync --input tracker-source.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer tracker publish TASK_ID --input tracker-source.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer tracker publish TASK_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer create --input task.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer message TASK_ID --message-kind handoff --text "Review the updated API contract" --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer inbox list TASK_ID
rabbithole --workspace /path/to/project multiplexer inbox accept TASK_ID MESSAGE_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer comment TASK_ID --text "Checked the task inputs" --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer queue TASK_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer retry TASK_ID --expected-revision BOARD_REVISION --yes
rabbithole --workspace /path/to/project multiplexer reconcile --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer run-queue --expected-revision BOARD_REVISION --yes
rabbithole --workspace /path/to/project multiplexer run-queue --expected-revision BOARD_REVISION --parallel-cli --parallel-limit 4 --yes
rabbithole --workspace /path/to/project multiplexer run-queue --expected-revision BOARD_REVISION --parallel-builtin --parallel-limit 4 --multi-agent-config roles.json
rabbithole --workspace /path/to/project multiplexer schedule TASK_ID --at 2026-12-10T18:30:00+01:00 --expected-revision BOARD_REVISION --yes
rabbithole --workspace /path/to/project multiplexer run-due --expected-revision BOARD_REVISION --yes
rabbithole --workspace /path/to/project multiplexer watch --watch-interval 30
rabbithole --workspace /path/to/project multiplexer run TASK_ID --expected-revision BOARD_REVISION --yes
rabbithole --workspace /path/to/project multiplexer run TASK_ID --expected-revision BOARD_REVISION --multi-agent-config roles.json
rabbithole --workspace /path/to/project multiplexer run-queue --expected-revision BOARD_REVISION --multi-agent-config roles.json
rabbithole --workspace /path/to/project multiplexer run-due --expected-revision BOARD_REVISION --multi-agent-config roles.json
rabbithole --workspace /path/to/project multiplexer answer TASK_ID --text "The API key is configured in the staging environment" --expected-revision BOARD_REVISION --yes
rabbithole --workspace /path/to/project multiplexer pause TASK_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project --global-storage /path/to/rabbithole-profile multiplexer stop TASK_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer approve TASK_ID --expected-revision BOARD_REVISION --yes
rabbithole --workspace /path/to/project multiplexer worktree prepare TASK_ID --base head --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer worktree inspect TASK_ID
rabbithole --workspace /path/to/project multiplexer worktree diff TASK_ID
rabbithole --workspace /path/to/project multiplexer worktree hunks
rabbithole --workspace /path/to/project multiplexer worktree apply-hunks --input selected-hunks.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project --global-storage /path/to/rabbithole-profile multiplexer worktree setup TASK_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project --global-storage /path/to/rabbithole-profile multiplexer worktree teardown TASK_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer worktree merge TASK_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer worktree close TASK_ID --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project --planning-transport openai --planning-endpoint https://api.example/v1/chat/completions --planning-model planner-model multiplexer factory plan --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --output docs/FEATURE-PLAN.json
rabbithole --workspace /path/to/project multiplexer factory import-plan --input docs/FEATURE-PLAN.json --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer factory validate --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json
rabbithole --workspace /path/to/project multiplexer factory inspect RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json
rabbithole --workspace /path/to/project multiplexer factory authorize RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --coverage-file docs/FEATURE-PLAN.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer factory prepare RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer factory run RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer factory integrate RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer factory verify RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project --review-transport openai --review-endpoint https://api.example/v1/chat/completions --review-model reviewer-model multiplexer factory review RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer factory publish-run RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer factory reconcile-publication RUN_ID --spec docs/FEATURE.md --policy-file .github/software-factory-policy.json --expected-revision BOARD_REVISION
rabbithole --workspace /path/to/project multiplexer flow export --output plan.json
rabbithole --workspace /path/to/project python-env list
rabbithole --workspace /path/to/project python-env create --env-name data --python-version 3.12
rabbithole --workspace /path/to/project python-env install --env-name data httpx pydantic
rabbithole --workspace /path/to/project python-env freeze --env-name data
```

`multiplexer plan` uses the shared three-round team planner with no tools. It
does not start the native worker or change the task board. It requires approval
before sending the goal and bounded local Git facts to the
selected Planning or primary model route, then writes a new inert Flow JSON
file. Review or edit that file before `multiplexer flow import`; import has its
own revision check and confirmation, adds drafts only, and never starts runs.
`--template-file` optionally applies a bounded reusable task template to each
draft. The file is resolved from `--workspace`, limited to 64 KiB, and validated
with the same task-template schema as the VS Code UI. Templates with custom
delegation roles also require `--multi-agent-config` so role IDs can be checked
against enabled roles; both files are resolved from `--workspace`. The Flow is
inert, while template permissions and auto-approval settings remain attached to
its task drafts and should be reviewed before import or queueing. Planning
redacts secret-like template text before sending it to the model. The planner
does not read VS Code settings or persistent queue preferences.

### Spec-to-draft-PR workflow

Repository contributors can run `node scripts/demo-software-factory-offline.cjs`
from the repository root for a deterministic fixture walkthrough of the full
local factory orchestration. It uses a temporary repository and local bare Git
origin, and blocks HTTP, HTTPS, TCP and `fetch` network calls. Planner, task,
policy-check, reviewer and GitHub boundaries are fixture substitutes; their
receipts are explicitly simulated and are not real execution, verification,
review or publication evidence. It exercises plan validation, draft-only
import, authorization, preparation, task state transition, local integration,
check/review transitions, an uncertain publication, and both reconciliation
outcomes. To retain a run report with environment and observed stage outcomes,
pass `--evidence OUTPUT.json`; the report records the limitations and does not
qualify live integrations or the OS sandbox. A smaller planning-only example
remains available as `node scripts/demo-software-factory-plan.cjs`.

The current source-bound offline fixture report is
[`software-factory-offline-demo-2026-12-11-source-bound-v13.json`](https://github.com/BDUG/rabbithole/blob/main/specs/evidence/software-factory-offline-demo-2026-12-11-source-bound-v13.json).
Its planning, task, check, review, GitHub and acceptance outcomes are fixtures;
the report shows the orchestration only and records zero network attempts. The
user accepted that offline scope only; live providers and production release
remain unqualified.

Factory authorization, worktree checkout, candidate inspection, integration,
verification, review and publication use a resolved Git executable, a private
empty hooks directory, cleared system/global configuration and no interactive
credential prompt. The host scans effective repository and linked-worktree
configuration for credential helpers, SSH commands, executable filters,
textconv drivers, custom remote helpers and URL rewrites; review diffs disable
external diff and textconv. Fetch, inspection and push revalidate the configured
fetch or push URL and pass that URL directly to Git. HTTPS publication uses the
GitHub CLI credential helper; SSH uses the resolved SSH executable with user
SSH configuration disabled and strict host-key checking. These host Git
operations remain outside the Bubblewrap boundary used for agent commands and
checks. Stale task-run, factory-run and setup leases are preserved for review;
after confirming the recorded process exited and checking the associated state,
remove the lock manually before retrying. Owner-token checks preserve a
replacement lease during release. Local leases do not coordinate shared boards.

Policy checks also run inside Bubblewrap. The sandbox resolves direct Rustup
toolchain executables (including the configured default toolchain) and mounts
the Rustup runtime read-only. When the repository's Playwright cache exists,
policy checks mount only `~/.cache/ms-playwright` read-only under the temporary
sandbox home; the rest of the host home remains unavailable. Check receipts
record those read-only runtime paths. The repository policy invokes
`node scripts/verify-suite.cjs --factory-policy-check`; that mode skips only
the integration case that would need a nested Bubblewrap user namespace. Run
`node --test codingagentlib/vscode/test/software-factory-cli.test.cjs` on the
host for that integration case. `verify-suite.cjs` prepares ignored generated
host helpers from their tracked canonical sources before running its checks.

For requirement-map quality qualification, copy
`specs/SOFTWARE-FACTORY-MAP-QUALIFICATION-TEMPLATE.json`, fill it only with
approved real specification/policy pairs and blinded reviewer records, then
run `node scripts/qualification/software-factory-map-score.cjs --input MANIFEST.json`.
The scorer validates recorded fields and hash syntax and reports exact
aggregate/per-area thresholds. It does not resolve source paths or verify
source contents/approvals, reviewer independence/blinding, or semantic scores;
a passing score still needs human release review. Its synthetic regression
checks run with `node --test scripts/qualification/software-factory-map-score.test.cjs`.

On Linux, `node scripts/qualification/software-factory-bwrap-probe.cjs --output specs/evidence/REPORT.json`
exercises the real Bubblewrap preflight and command-invocation boundary in a
temporary workspace. It checks workspace and private-`/tmp` writes, environment
clearing, a synthetic host-home marker, and host-loopback isolation. The retained
report qualifies only the observed host and does not run policy checks or live
provider, editor, reviewer, or GitHub stages.

`node scripts/qualification/software-factory-bwrap-failclosed.cjs --output specs/evidence/REPORT.json`
checks rejected workspace and command inputs, unavailable executables, and
fail-closed preflight behavior. The non-Linux, missing-Bubblewrap, and invalid-
version cases use dependency-injected fixtures; they do not qualify other host
platforms or broken system installations. See the [retained report](https://github.com/BDUG/rabbithole/blob/main/specs/evidence/software-factory-bwrap-failclosed-2026-12-11-source-bound-v3.json).

`node scripts/qualification/software-factory-webview-probe.cjs --output specs/evidence/REPORT.json`
loads the production Multiplexer markup and client in Playwright Chromium and
checks the factory menu action, duplicate-launch guard and host-settlement reset.
It makes no provider or GitHub requests and does not qualify the installed VS
Code host or factory backend stages.

`node --test codingagentlib/vscode/test/software-factory-cli.test.cjs` also
includes a Linux loopback integration fixture for an authorized factory task.
It uses the actual CLI and native worker to write into a prepared task worktree,
with deterministic local provider replies and a local bare Git origin. It makes
no external provider or GitHub calls; the fixture does not qualify live model
quality, human acceptance, publication, or installed-editor behavior. The
retained [current-host outcome report](https://github.com/BDUG/rabbithole/blob/main/specs/evidence/software-factory-loopback-host-2026-12-11-source-bound-v10.json)
records the automatic task commit, candidate integration, passing Bubblewrap
policy check, and deterministic review result.

The latest Linux x64 installed-flow checks and exact VSIX provenance are
recorded in the [current source and package status](https://github.com/BDUG/rabbithole/blob/main/specs/APPS-STATUS-REPORT.md#current-source-package-and-verification).
Installed-flow evidence covers factory planning and draft import, authorization,
a fixture task, candidate verification/review, and uncertain draft-PR
publication/reconciliation. Provider and GitHub commands use deterministic
local fixtures; no real PR or live model quality is qualified. Linux evidence
does not qualify Windows, macOS, shared multi-install execution, or human release
acceptance.

To reproduce on Linux, first build a local VSIX and then run the installed-flow harness:

```sh
npm run package
VSCODE_EXECUTABLE=/path/to/VSCode/electron VSCODE_CLI=/path/to/code \
  VSCODE_VSIX=/path/to/rabbithole-0.30.0.vsix VSCODE_TEST_REPORT=/path/to/report.json node scripts/test-installed-flow.cjs
```

The harness installs the package into a disposable profile and workspace.

Run `factory plan` with the human-authored spec, repository policy, a Planning
provider route and a new output path. After confirmation, the no-tools planner
uses three bounded rounds over the pinned spec, policy summary and a bounded
repository file inventory. It writes one inert plan JSON file with a proposed
task DAG, requirement-to-task/check coverage and a rationale for each mapping,
assumptions, and unresolved
questions; it does not change the board. In VS Code, choose **Spec-to-PR
factory** from the Agent Multiplexer’s More tools menu to plan from a spec,
import a reviewed plan, or continue a run-level pipeline. Planning uses the
configured HTTP Planning route. Import validates the plan against its pinned
spec and policy, shows permissions, coverage, the planning audit, assumptions
and unresolved questions, and adds draft tasks only after confirmation. On a local board, the
menu also exposes authorization, worktree preparation, task execution,
integration, verification, independent review, draft publication, inspection
and publication reconciliation through the same factory CLI engine. Inspect
opens full saved evidence as JSON; publication and reconciliation offer to open
the draft PR only after its URL matches the pinned repository. Run-level
factory tasks use the headless host with the authorized model-call and elapsed
time budgets, per-task permissions, configured executable intersection and
per-action tool approval. After a successful task, the host validates changed
paths and creates a local task commit without granting the model Git command
permission. On Linux, command-enabled built-in worktree tasks
and policy checks run through Bubblewrap: only the authorized worktree and a
temporary filesystem are writable, the host environment is cleared, system
runtimes are read-only and network access is unshared. Authorization pins the
sandbox profile and resolved command paths. Missing Bubblewrap, changed command
paths or unsupported hosts fail closed. Direct CLI coding sessions and external
CLI tasks keep their documented host permission boundaries. Commands must
resolve to direct system or Rustup executables; Snap dispatcher aliases fail
closed because their host runtime is not mounted. Shared boards support planning, draft import and read-only validation;
authorization through publication still requires a local board. Shared board
mutation paths use coordination-head CAS on Qdrant, SurrealDB, OpenSearch and Elasticsearch;
Weaviate retains the legacy append path. Factory run stages still keep manifests,
receipts and Git artifacts locally and do not call the shared coordinator
primitives, so shared run fencing and cross-install recovery are unavailable.
The bounded Git artifact helper preflights pack object and delta sizes before
Git indexes a bundle; the factory stages do not call it yet.
See the [remote workspace store specification](https://github.com/BDUG/rabbithole/blob/main/specs/REMOTE-WORKSPACE-STORE-SPEC.md). The command-line path remains
available below. On the CLI, review or edit the plan,
then run `factory import-plan` with the current board revision. Import confirms
the exact plan and adds draft tasks only.

Use the plan JSON itself as `--coverage-file` when authorizing those imported
task IDs. Planning audit questions, risks, gaps and coverage issues are retained
as unresolved items; authorization stops until a human resolves them in the
reviewed plan. `factory authorize` pins
one specification, policy, requirement map, task DAG, task permission snapshot,
the effective task executable list, Linux Bubblewrap profile/version and
resolved executable paths, and clean origin base SHA. The executable
list is the intersection of the policy's executable list and the invocation's
`--allow-command` values at authorization time; the approval shows that list and
each command-enabled task's effective list. Later runs intersect it with the
current invocation allowlist, so a changed setting can narrow permissions but
cannot add an executable to the authorized run. A command-enabled legacy run
without this pinned list fails closed and needs a fresh authorization. The CLI
records a private manifest and requires approval of the exact graph and
effective task edit/command permissions.

Run `factory prepare` to create every task worktree at the pinned base commit.
`factory run` queues and executes the authorized task DAG in dependency order;
its imported plan tasks use the already approved run permissions and stop on a
failed, paused, interrupted or otherwise non-completed attempt. Use the normal
task recovery and review controls before resuming. `factory integrate` then
merges completed commits into a separate run candidate in dependency order. A
conflict keeps the candidate for human resolution. `factory verify` shows and runs the policy's
literal-argument commands against the integrated commit after approval.
`factory review` requires a separately configured `--review-*` provider route,
reviews the complete redacted diff up to 1 MiB in non-overlapping 32 KiB
segments, synthesizes the segment findings, and asks the human to accept them.
This is a separate no-tools review pass; its route may still use the same
provider or model as implementation, so the receipt does not claim model
diversity or replace human acceptance.
Finally `factory publish-run` confirms the repository, branch, head SHA,
coverage, checks and review before pushing and creating one GitHub draft PR.
A recorded `publishing` state blocks normal retries if a GitHub write outcome is
uncertain. Use `factory inspect` to read run receipts and
`factory reconcile-publication` to record a matching draft PR after a read-only
GitHub inspection. If no matching PR exists, publication is not retried
automatically. No factory action marks a PR ready or merges it.

The policy can bound task count, cumulative configured run time and model calls,
cap edit/command permission, limit per-task native tools and executables, require
independent review, require literal-argument checks, protect or deny path
prefixes, and pin a GitHub repository. Each task's saved tool list must be a
subset of policy; a task without an explicit selection receives the policy's
full native tool list. Task command tools require task command permission and
an executable present in the policy and invocation `--allow-command` values
when authorization is created. The saved per-run intersection is rechecked
against current invocation values for every task attempt; current configuration
changes cannot expand it.
Elapsed-time limits stop each attempt at the remaining cumulative budget,
including retries. The host also blocks outbound provider requests when the
run's model-call allowance is exhausted across task calls, retries, routed role
calls and independent-review requests. Review attempts are recorded before the
provider request. Requirement coverage is supplied by the
operator through plan review; the planner proposes it and audit questions,
risks, gaps and coverage issues block authorization until a human resolves them
in the reviewed plan. The review route refuses diffs above 1 MiB
rather than silently reviewing a partial patch. The VS Code Multiplexer UI
exposes spec planning, reviewed draft import and execution stages for local
boards. Shared boards support planning, draft import and read-only validation;
authorization through publication still requires a local board.
`factory validate` is read-only; the previous `factory publish
TASK_ID` command remains available only for policies that do not require
independent review. Validation reports whether Bubblewrap and the effective
task/check executables are available, without running policy checks.
Its report separates input validity from execution readiness and returns
`blocked` when the environment cannot support the policy; that result exits
with status 2 so scripts cannot mistake a blocked preflight for readiness.
`factory run` also exits 2 when a task does not complete, and
`factory reconcile-publication` exits 2 when no matching draft PR is found;
both outcomes need inspection before automation continues. The VS Code factory
menu surfaces blocked, stopped and unreconciled results as warnings; validation
opens its JSON report, and run/reconciliation stages refresh the task board.
The template file uses the normalized global-template shape:

```json
{
  "id": "reviewable-change",
  "name": "Reviewable change",
  "title": "Implement a reviewable change",
  "goal": "Implement the assigned work and report what changed.",
  "mode": "build",
  "edits": false,
  "commands": false,
  "reviewRequired": true,
  "autoApproveRun": false
}
```

`specification draft` uses the VS Code questionnaire protocol without starting
a native worker or inspecting project files; it reads only the explicitly
supplied request JSON. Its `--input` file is a regular JSON
file (up to 64 KiB, resolved from `--workspace` or the current directory) with
`command` and optional `answers` fields; answer keys
are `outcome`, `scope`, `constraints`, `acceptance`, `verification` and
`questions`. The command is limited to 30,000 characters and each answer to
4,000. The request is shown for local confirmation before one tool-free model
call; `--yes` confirms noninteractively. Use `--specification-*` options or
`CODINGAGENT_SPECIFICATION_*` variables to choose a route. The default output is
a Markdown draft; `--format json` writes the structured specification instead.
`--output` creates a new file relative to the same base and refuses to overwrite an existing one. Without
`--output`, the result is returned as JSON, including Markdown when selected.
Requirements, tasks and verification remain proposed draft content; no checks
are run and the command does not start a coding session.

For example, `specification-request.json` can contain:

```json
{
  "command": "Add a CLI command that exports selected project reports.",
  "answers": {
    "outcome": "Maintainers can generate a reviewable report from a terminal.",
    "scope": "CLI input validation and a new Markdown output file.",
    "constraints": "Do not edit source reports or claim checks were run.",
    "acceptance": "A valid request produces a structured draft with observable criteria.",
    "verification": "Propose checks; do not execute them.",
    "questions": "Which report formats should be supported?"
  }
}
```

`python-env` bridges to the existing `codingagentlib` Python runtime and does
not start the Rust worker or contact a model. It requires Python 3.10+ and the
Python SDK installed in that interpreter, or a source checkout (the CLI adds
the checkout root to `PYTHONPATH` automatically). Use `--python-command` or
`RABBITHOLE_PYTHON` to select the Python executable. Managed environments live
under the Python runtime's private `.suite-agent/pyenvs` directory; `uv` is
preferred, with `venv` and `pip` as the fallback. `--allow-command` values are
passed to the Python runtime's executable policy; without them it uses its
standard `uv`, `python3`, and `python` candidates. Package arguments are passed
as literal argv values and validated as PEP 508 package requirements.
`--python-version` needs `uv` and must pass the selected `--allow-command`
policy when one is supplied. The returned JSON is capped at 16 MiB; larger
environment inventories fail rather than being truncated.

`snapshot` exposes the extension's local workspace snapshots. Creation, deletion
and restore show the affected workspace and files and require confirmation or
`--yes`; restore can overwrite changed files and delete files created after the
snapshot. `memory` manages the extension's local project-memory notes. Pass
`--global-storage` (or `RABBITHOLE_GLOBAL_STORAGE`) to use the same store as an
extension install. Saves read a JSON note file and use revision checks for
updates; writes and deletes require confirmation or `--yes`. These commands do
not synchronize through a configured shared database. Add `--project-memory` to
a built-in `run`, `resume`, `multiplexer run TASK_ID`, `multiplexer run-queue`,
or `multiplexer run-due` to search the current project's notes for each task
goal, include up to six matching or pinned references in the model request, and
bind that revisioned note snapshot to the session. Queue recall requires all
tasks in the selected batch to use the built-in executor.
This opt-in requires global storage; `--project` selects the same namespace
used by `memory` commands. Memory text is user-managed reference data, not
instructions, permission or verification.

`multiplexer` reads and updates the local `.codingagentlib/multiplexer/board-v1.json`
board using the extension's task model. Every board mutation requires the
revision from the latest `multiplexer list`; task creation, updates, queueing,
archive and delete show a summary and require confirmation or `--yes`. Queueing
marks a task ready but does not start it. Flow import creates inert task drafts;
Flow export omits run state. `message`, `inbox accept|dismiss`, and `comment` add
task handoffs/status requests, accept or dismiss pending input, and keep board
discussion; an accepted handoff becomes untrusted context for the next explicit
task run. `multiplexer answer` resumes a paused built-in task with its saved
session after showing the pending question and answer in the normal run
approval; answers are limited to 6,000 bytes. It does not answer external CLI
tasks or start a task without a pending question.
`multiplexer resolve TASK_ID` opens a temporary, tool-free chat for a paused,
failed or interrupted built-in task with a saved session. With a terminal, omit
`--text` to exchange several messages in memory until `/exit`; use `--text`
for one request. Each message shows the task, configured headless route policy
and request before sending, and non-interactive use requires `--yes`. The chat uses
the bounded saved-session transcript and does not change the task or session.
Browser-login providers are unavailable; saved non-default task providers must
be matched by the explicit CLI route options.
Review its reply, then use a separate `multiplexer run TASK_ID --follow-up
TEXT --expected-revision REVISION` command to resume under the normal run
approval.
`multiplexer evals list|show|import|export|delete|report` manages and inspects
workspace-authored Agentic Evals suites. The CLI uses the shared
`multiplexer_evaluations` record when its shared database is configured and
otherwise reads the workspace-local Evals store. Import and delete require
confirmation or `--yes`; import assigns fresh suite and case IDs. Export writes
only a suite definition to a new file, and report reads the retained run record.
Reports summarize recorded case outcomes and available calls, elapsed time and
provider-reported tokens; missing receipts remain unavailable.
`multiplexer evals report RUN_ID` reconciles the saved report with current task attempts, so an
abruptly stopped run is shown as interrupted and missing tasks are reported
when its complete case-task set is present on the local board. Shared reports
from another install retain their latest saved snapshot and explain why local
tasks were not used for reconciliation.
`multiplexer evals run SUITE_ID --expected-revision REV` creates separate committed-HEAD worktrees
for each case, runs them sequentially through normal task approvals and
verification, and retains results without merging case changes.
`multiplexer tracker sync` reads up to 1000 issues across at most 10 provider
pages, imports new issues as local drafts and refreshes linked task titles/goals
using their saved field hashes. It reports when the 10-page cap leaves more
source records to read. The local board still holds at most 100 tasks.
Supply provider and
project settings in a small JSON file, for example:

```json
{
  "provider": "linear",
  "target": "TEAM_ID"
}
```

For Jira, Azure DevOps, YouTrack, OpenProject and Redmine, also set `baseUrl`;
Jira Cloud needs `jiraUser`. GitHub Projects needs `projectId`; publishing a
new issue also needs `--target owner/repository` if the source file has no
target. The source file rejects unknown fields, including credentials. Each
sync or publish asks for the token through hidden terminal input; it is not
written to the board or a CLI config file. These actions require the local
Suite server tracker bridge and the Rust tracker MCP binary. Pass
`--relay-url` to select the local Suite server when it is not at
`RABBITHOLE_RELAY_URL` or `http://127.0.0.1:8000/api/chat`.

Tracker actions require `--expected-revision` from the latest `multiplexer
list`, and no task may be running. Sync never deletes tasks or imports remote
status as local lifecycle state. It preserves local-only title/goal edits and
reports two-sided conflicts without overwriting either side. `multiplexer
tracker publish TASK_ID` creates an issue for an unlinked task or updates only
the title and goal of a linked issue, after showing the data transfer and
asking for confirmation. A timeout is not retried; inspect the provider before
trying the write again. Task status, permissions, comments and sprint state are
not synchronized.
Interrupted external CLI tasks require `multiplexer retry` before queueing: it
shows the saved worktree branch, commit count and changed paths, then queues a
fresh attempt only after approval. It never starts the process; use `run` for
the separate launch approval.
`multiplexer run-queue` snapshots the queued task IDs, orders prerequisites
before dependents, and runs ready tasks sequentially. Built-in tasks marked
`autoApproveRun` in the saved board skip the task-level launch prompt, matching
the VS Code task setting; browser and MCP actions still use their own reviews.
Other tasks receive the normal launch approval. The queue stops at the first
decline, failure, cancellation or review gate, and leaves later tasks queued.
Use `--parallel-cli` or `--parallel-builtin` to opt into ready batches, with
`--parallel-limit 1`, `2`, `4` or `8` setting the maximum batch size (default
8). Every task
in a parallel batch needs a distinct prepared worktree and completed
prerequisites. Parallel external CLI batches use detached CLI tasks and clean
worktrees; terminal-mode tasks continue sequentially. The CLI reviews the whole
batch before launch and serializes task-scoped board updates. Built-in tasks
still follow their saved run-approval setting, and browser or MCP actions still
receive individual review. Parallel mode is invocation-only; sequential
execution remains the default. Terminal-mode CLI tasks cannot be combined with
`--jsonl`.
`multiplexer pause TASK_ID --expected-revision REVISION` can request an
action-boundary pause for one running built-in task owned by a headless CLI. It
checks the board revision and run process identity before sending the platform
pause signal. It refuses to signal when that process owns multiple built-in
tasks, because the signal would pause the whole batch. External CLI tasks can
be stopped with `multiplexer stop` but cannot be paused.
`multiplexer schedule TASK_ID --at ISO-8601` saves a one-time run time (one
minute to one year ahead); `unschedule` returns it to the queue. A scheduled
task runs only when `multiplexer run-due` is invoked at or after its due time.
That command snapshots the due set when it starts, runs those tasks in order
through the normal task-level approval, and stops after the first task that
does not complete. Built-in tasks with saved `autoApproveRun` skip that prompt;
browser and MCP action reviews still apply. Tasks reaching their due time during
the invocation wait for the next `run-due`. A closed terminal cannot run
scheduled work; invoke `run-due` from a foreground terminal or an external
system scheduler, and refresh the board revision before each invocation.
`multiplexer watch` is a foreground alternative: it rereads the board at the
configured poll interval (1–300 seconds, default 30), starts due tasks through
the same approval and saved auto-approval rules, and keeps watching for later
schedules. Stop it with Ctrl-C or SIGTERM. Run it in a terminal or supervise it
with the operating system if it should stay active after the shell closes.

Task JSON accepted by `multiplexer create` and `multiplexer update` includes the
same `inputSchema` and `outputSchema` fields as the VS Code task editor. Set
`autoRestartOnHostRestart: true` on a detached external CLI task to opt into one
automatic retry after a host interruption. Schemas
are bounded object schemas with nested objects and primitive string, number,
integer and boolean fields. Each input-schema property is keyed by a selected
prerequisite task ID and describes that task's `resultData`; the CLI checks the
dependency IDs, required fields and producer/consumer schema compatibility
before saving or running the task. Completed structured results are passed to
the next task as untrusted JSON context. A task with an output schema must end
with one raw JSON object in its final summary. The CLI parses and validates it
before saving and returning `resultData`; invalid output fails the task and
keeps dependents blocked. External CLI tasks cannot use structured data ports.

The CLI can run a queued built-in task after showing its provider route,
permissions, tool/skill selection, dependencies and verification checks. It
records a task attempt, saved session ID, result status and provider-reported
usage on the board. A task configured for result review remains in `review`
until `multiplexer approve` confirms it and unblocks dependents. Before other
Multiplexer actions, the CLI automatically reconciles headless-owned attempts
unless a supplied `--expected-revision` is stale; explicit `recover` and
`reconcile` commands bypass this pass. Verified dead
built-in attempts and terminal CLI attempts become interrupted; detached CLI
runtime receipts update completed outcomes. Live process state, VS Code-owned
attempts marked running, and missing or unverifiable leases are left untouched.
The CLI reports deferred attempts and keeps revision checks on its own board
writes.
`multiplexer recover` checks a dead task against its process lease.
`multiplexer reconcile`
scans all headless-owned attempts marked running and applies the same checks to
each one under revision guards; live attempts are reported, and unverifiable
leases or runtime receipts are deferred for inspection. Both commands need no
native worker. Detached-task reconciliation needs the matching global storage.
Normal Multiplexer CLI invocations also reconcile verified stale attempts at
startup (except explicit `recover` and `reconcile` commands). If a detached CLI
task has `autoRestartOnHostRestart: true`, startup starts its one saved-policy
retry without another launch prompt only when the supervisor confirms both old
processes are gone, no other task is running, prerequisites remain complete,
the prepared branch is unchanged and clean, and any setup receipt is current.
The retry runs under a detached supervisor; `watch` holds due schedules while
it remains active. A skipped retry consumes the one-time allowance and leaves
an explanation on the interrupted task. Without a safe restart, use explicit
recovery after reviewing the worktree; `multiplexer retry` queues a fresh
process for a separate approved `run` or `run-due` launch. Inspect the saved
session before resuming a built-in task.
Built-in tasks can use bounded team delegation when their saved task has
`multiAgent: true`. New CLI task sessions support the headless default roles and
the task's selected subset. Pass `--multi-agent-config roles.json` to a new
built-in task run or an all-built-in task batch to supply custom roles and
budgets; the file can also set `enabled: true` to enable delegation for that
invocation. Batch configuration is rejected if the batch contains external CLI
tasks or saved-session resumes. Sessions already created in VS Code resume
with their saved role definitions and budgets. The launch summary displays
the role prompts, model IDs, permissions and resource limits used.
Detached external CLI tasks also run from their ready task
worktree. They require `--global-storage` (or `RABBITHOLE_GLOBAL_STORAGE`) and
use the extension's detached supervisor, private MCP status tools, bounded
redacted output, execution receipt and process recovery. The run approval shows
the expanded executable and arguments, worktree, timeout and execution
boundary; `--yes` explicitly approves that run. Interrupted external CLI tasks
can be retried as fresh processes after the supervisor confirms the old process
is gone. External CLI execution does not require the native worker or a model
provider route. `multiplexer stop` can signal an orphaned detached CLI through
the supervisor socket; use `multiplexer recover` afterward to record its final
receipt if the original CLI process no longer owns the run. `multiplexer
run` also supports tasks configured for Interactive VS Code terminal mode by
launching their literal executable and arguments as a foreground child in the
calling terminal. Terminal output is inherited directly and is not captured,
redacted or stored; `--jsonl` is unavailable for that run. It needs no
`--global-storage`. `multiplexer stop` can signal its verified process group
when running non-interactively or its direct child in a live terminal; `recover`
checks the saved process
identity before marking a dead attempt interrupted.
`multiplexer
worktree setup|teardown` runs a configured
prepared-worktree command only after displaying its expanded arguments,
environment metadata and execution boundary. These commands require the same
global storage path for the shared port registry; successful setup receipts
gate task launch, and a current successful teardown receipt gates worktree
close. Their output is secret-redacted and bounded, and failures leave the
worktree available for inspection. `worktree hunks` lists bounded IDs for
diffs across ready task worktrees; `worktree apply-hunks` accepts a JSON array
of those IDs, shows the exact patch preview, rechecks the selection after
approval and applies it to a clean base workspace and Git index without a
commit. This path does not use a shared workspace database. `multiplexer
worktree`
can prepare task branches from committed HEAD, the fetched origin default branch
or an origin pull request, then inspect/diff, merge committed changes into the
local Git base, and close clean worktree directories. Each mutation shows the
target and requires confirmation or `--yes`; remote bases contact `origin` only
after approval. `--allow-dirty-base` explicitly starts from the committed remote
or local base and excludes uncommitted base-workspace changes. Built-in tasks
with ready worktrees run inside those isolated directories. Merge updates local
Git directly and does not commit through a shared workspace database. CLI task
queue execution remains local and sequential. Built-in tasks support the
headless default delegation roles, task answers, task-resolution chat, task
inbox handoffs and typed data ports. Closed-terminal schedules still require
an active `run-due` invocation; shared-board writes and persistent custom
Multiplexer role editing remain unavailable.

`shared configure` reads a JSON file containing `provider`, `endpoint`,
`collection`, `tenantId`, `workspaceId` and optional `apiKeyEnv`. It stores that
non-secret configuration and per-workspace sync state under
`--shared-storage` (default `RABBITHOLE_SHARED_STORAGE`, then the platform CLI
config directory). The API key is read from the named environment variable,
defaulting to `RABBITHOLE_SHARED_API_KEY`; it is never saved by this CLI.
For example, `shared-store.json` can contain:

```json
{
  "provider": "qdrant",
  "endpoint": "https://qdrant.example.test",
  "collection": "rabbithole_workspace",
  "tenantId": "team-blue",
  "workspaceId": "product-repo",
  "apiKeyEnv": "TEAM_QDRANT_KEY"
}
```

Set `TEAM_QDRANT_KEY` in the environment before connecting.
`shared connect` explicitly confirms before creating or verifying the provider
schema and workspace manifest. `shared status` reports local configuration;
`shared verify` checks the remote schema. `shared migrate-files` uploads the
workspace's regular files, including `.env` files, after showing a count and
byte total; local files remain in place. `shared sync` uploads local changes
and pulls shared files into the workspace. Both commands require confirmation,
keep a private local synchronization cursor, and use a local process-identity
lock so two CLI processes do not overwrite that cursor. If a CLI crashes,
`shared recover-lock --expected-revision HASH` can remove the lock only after
the previous process is verified gone. `shared conflicts` lists concurrent
remote file revisions and their fingerprint; `shared resolve PATH --choice
local|REVISION --expected-revision HASH` requires that fingerprint and
confirms before choosing bytes. A closed CLI does not synchronize in the
background.

`shared factory list` and `shared factory inspect RUN_ID` read the authoritative
coordination head, completed-run registry and transition receipts when shared
run records are present. Inspection does not download artifact bytes, resume a
run or contact a model or GitHub. Weaviate does not support the required head
compare-and-set and cannot use these shared factory operations.

Shared Multiplexer board commands can inspect remote revisions, migrate the
local board once, import a reviewed shared revision into an empty local board,
publish a complete local board as a child of a reviewed shared revision, or
resolve sibling revisions by selecting a saved version. Use the local and
shared revision values reported by `shared board status`; import and publish
require both `--expected-local-revision` and `--expected-revision`, and confirm
the complete task data transfer before writing. Import refuses a nonempty local
board or a shared board with running tasks. Publish refuses local running tasks
and requires the shared revision to remain the single current head. Competing
remote writes are retained as conflicts. These commands do not automatically
synchronize subsequent local edits or run tasks from shared state.
`shared sessions migrate` starts the local native
worker, copies saved transcripts into immutable shared pages after confirmation,
without sending a model request, and leaves local sessions in place.
`shared sessions status|conflicts` lists remote session revisions; `resolve`
selects one saved branch. `shared sessions import SESSION_ID` validates a
conflict-free remote snapshot and copies it to the local native store as a
paused session. Resume it with the ordinary `resume SESSION_ID` command.
Afterward, `shared sessions publish SESSION_ID --expected-revision REVISION`
can publish an event history that extends that exact shared snapshot as an
immutable child revision; use the revision shown by `shared sessions status`.
Concurrent updates remain visible as branches and require conflict resolution.
Sessions are not synchronized automatically, and this CLI path does not include
Multiplexer task worktree sessions. It still does not migrate or synchronize
task worktrees, runtime files, project memory, browser flows, or follow-up
suggestions. It uses a private CLI config and credential environment variable
rather than VS Code settings and SecretStorage.
Database logical IDs are not access controls; provider-side credential
permissions remain required, and the adapters do not provide atomic
multi-install writer fencing.

When a built-in task explicitly selects `browser_*` tools, the CLI runs them in
the headless Playwright browser. Each navigation, snapshot, click, type, key
press, back/forward history move, screenshot or flow operation requires its own interactive approval, even after
`multiplexer run --yes`. Install Chrome, Edge or the Playwright Chromium browser
for the host. Set `--global-storage` (or `RABBITHOLE_GLOBAL_STORAGE`) to use the
same `multiplexer-browser-flows` and `multiplexer-browser-artifacts` storage as
the extension. Flow recordings omit typed
values, and replay executes one action at a time with fresh input for recorded
typing. The CLI uses an isolated headless browser context; it does not reuse a
signed-in VS Code browser profile. Screenshots are saved for inspection. Pass
`--input-modalities text,image` on a built-in `run`, `resume`, Telegram serve or
Multiplexer task run to declare that the configured models accept images. The
run approval shows this setting. It gates browser screenshot forwarding;
explicit image files supplied with `--attach` retain their normal attachment
behavior. After an individually approved
`browser_screenshot` action, the CLI attaches that screenshot to later model
requests while its receipt remains in the selected history view; the screenshot
is size- and SHA-256-checked before sending. With the default `text` modality,
screenshots remain local artifacts and are not sent to the model. The same
modality declaration applies to every configured route for that invocation.

`knowledge` exposes the Rust worker's project graph store: bounded source
refresh, query, stats, ontology/history reads, graph export/import, ontology
import, annotations, relationships and manual-node removal. Refresh and every
graph write show a summary and require confirmation or `--yes`; writes other
than refresh also require the revision from the current export. The graph lives
in the workspace's private `.codingagentlib-rust` state directory and contains
derived code/source references plus any manual annotations. Imported text is
reference data, not project instructions.

`scripts` exposes session-local managed Python scripts. `write`, `delete` and
`run` require the target session's saved permissions; starting a write session
with `new` requires `--allow-edits`, and running also requires saved command
permission plus an allowlisted interpreter supplied to the CLI. Script writes
use `--expected-hash` from a prior read (`missing` for a new path). `run` takes
literal JSON argv from `--args-file`; it does not invoke a shell. Python
environment creation/package installation and the extension's environment
picker remain unavailable. Script receipts and output stay in the native
session store and can be inspected with `output` while the session is usable.

Direct `tool SESSION_ID|new TOOL_NAME` calls expose the native reusable tool
operations `tool_list`, `tool_read`, `tool_save` and `tool_run`. The saved tool
catalog is workspace-scoped in `.codingagentlib-rust/tools/`; shared database
mode routes saves through its revisioned workspace mediator. `tool_save`
requires edit permission and the current `expectedRevision`; `tool_run`
requires command permission and an interpreter allowlisted for that invocation.
Use `--arguments-file FILE` for a JSON object too large for a shell argument;
it accepts a regular file up to 14 MiB, and reusable tool source remains capped
at the Rust worker's 2 MiB limit. The `tool_save` confirmation shows source size
and SHA-256 instead of printing the full source. Direct calls show the tool and
arguments for local confirmation unless `--yes` is supplied. They do not
execute during catalog listing or reading.

Model handoff supports the extension's `off`, `shadow` and `auto` modes. A
continuation role is optional; when configured, shadow mode asks the readiness
evaluator but retains the primary model, while auto may switch once after
evidence-backed readiness. The default evaluator is the primary model unless a
detector route is supplied. Evaluator requests can incur additional provider
calls. Resuming a session requires the same handoff mode and role identities
that the session saved.
Provider attempts and token counts reported by the provider are included in run
results and JSONL events; the CLI does not estimate provider pricing.
When a built-in `run` or `resume` fails with a provider error, the CLI prints the
shared sanitized provider-recovery report to stderr. Add `--recovery-output
PATH` to save the same JSON as a new file (existing files are never
overwritten). It includes the saved session ID, retry/token counters and most
recent history-budget metadata, while omitting credentials, endpoints, prompts,
response bodies and raw exception text. Review this local diagnostic data
before sharing it. In an interactive terminal, you can explicitly resume the
saved session after reviewing the report and append a follow-up describing the
provider fix or next step. This requires a separate confirmation; `--yes` does
not approve recovery resumption. Saved session permissions remain unchanged.
Headless runs use the same compact history view as the extension by default.
`--history-budget` sets its soft JSON-character budget (8,000–500,000; default
80,000), and `--history-mode full` sends the full model history. This changes
the model request only; the native session audit remains complete. Compaction
preserves follow-ups and pinned records and exposes exact original offsets for
`read_history`. Large successful results appear as bounded, redacted previews;
the agent retrieves their remaining JSON through the session-scoped, paged
`read_tool_output` tool. `--history-mode full` disables both projections.
`context SESSION_ID` previews retained event and character counts without
contacting a model.

Headless runs also expose the extension's Decision Model and completion Judge.
`--decision-mode auto|off|assist|gate` defaults to `auto`: it is inactive without
a decision route and uses advisory decisions when a route is configured. `gate`
also asks the decision model to approve proposed actions and completions.
`--judge-mode auto|off|complete|strict` defaults to `auto`: it is inactive
without a judge route and checks complete outcomes when configured; `strict`
judges every completed response. Use `--decision-*` and `--judge-*` route flags
to override the model endpoint, transport, key environment variable, headers or
relay profile independently. An explicitly enabled mode without a matching role
route uses the primary provider. The CLI asks for these settings in run approval;
decision and judge calls are additional provider requests and can incur costs.
The corresponding `CODINGAGENT_DECISION_*` and `CODINGAGENT_JUDGE_*`
environment variables are available for unattended invocations.

Headless `run`, `resume` and built-in Multiplexer runs also support optional
solver/critic consultation with `--collaboration-mode adaptive|always` and
`--collaboration-members '[{"purpose":"review","role":"critic"}]'`. Member
purposes must have routes configured with the corresponding `--planning-*`,
`--review-*`, `--research-*`, `--specification-*`, `--decision-*`, `--judge-*`,
`--continuation-*` or `--detector-*` options. Advisor calls use the same host
credential routing, are recorded in the native session, and cannot execute
tools. The default is off. Consultations add provider calls and latency.

```sh
rabbithole --workspace /path/to/project run \
  --decision-mode gate --decision-model decision-model \
  --judge-mode complete --judge-model judge-model \
  --goal "Implement and verify the requested change"
```

For a Streamable HTTP server, `private-mcp.json` has this shape; keep the file
private (`chmod 600 private-mcp.json`):

```json
{
  "name": "Project MCP",
  "engine": "",
  "transport": "http",
  "endpoint": "https://mcp.example.org/mcp",
  "headers": { "Authorization": "Bearer PROVIDER_TOKEN" }
}
```

For stdio, set `transport` to `stdio` and provide `command`, literal `args`,
optional `cwd`, and optional `env`. Shell interpolation is not used.

RAG profiles are saved as private JSON, with credentials moved to a separate
private CLI store. Profile input files containing API keys must have mode 600.
For example:

```json
{
  "provider": "qdrant",
  "endpoint": "https://vectors.example.org",
  "collection": "project-docs",
  "namespace": "",
  "searchMode": "hybrid",
  "topK": 5,
  "minScore": 0,
  "apiKey": "PROVIDER_TOKEN",
  "embeddingEndpoint": "",
  "embeddingModel": "",
  "embeddingApiKey": "",
  "contentApiKey": ""
}
```

`rag profiles activate PROVIDER` selects the active provider in the private CLI
RAG store; it does not change VS Code settings or VS Code SecretStorage.
`rag sources add` stages bounded UTF-8 files locally. `sources propose` sends
bounded excerpts to the selected API or relay model without tools and returns a
reviewable plan file. The optional `--research-transport`, `--research-endpoint`,
`--research-model`, `--research-api-key-env`, `--research-headers-file`,
`--research-profile-id` and `--research-profile-revision` flags select the VS Code
Research & RAG purpose route for direct proposals; otherwise the primary route
is used. Equivalent `CODINGAGENT_RESEARCH_*` variables are supported. Add
`--relay-worker` to use the active profile in the local Suite relay; research
route flags do not apply in that mode. The CLI starts one read-only, no-tools
audit session per bounded source batch, with at most four batches running
concurrently and a 30–180 second model-request timeout (180 seconds by default).
`--relay-url` selects the loopback relay (default `RABBITHOLE_RELAY_URL` or
localhost), and Ctrl-C/TERM cancels active workers. Paths and excerpts are sent to the relay
only after the proposal confirmation. The relay sessions retain their bounded
source excerpts and proposal event for inspection; no workspace files or remote
database records are changed by proposal. `rag index staged` confirms each
remote destination before sending chunks. `run --rag` opts one run into the
active provider's read-only search tool and shows its endpoint and collection
in run approval. These RAG stores are separate from VS Code SecretStorage and
`--global-storage`.

`research docs --query QUERY [--target-stack STACK] [--max-results N] [--max-chars N]`
searches public documentation, asks before sending the query and again before
fetching selected result URLs, then returns bounded untrusted excerpts. It uses
the existing public-URL guarded fetcher, does not call a model or inspect the
workspace, and writes nothing. VS Code offers the same flow through
**RabbitHole: Look Up Documentation** and opens the excerpt in an untitled
Markdown document.

`research synthesize --input REQUEST.json [--output BRIEF.json]` sends one to
five supplied source excerpts to the Research & RAG route, falling back to the
primary route. The JSON input contains `objective`, optional `targetStack`, an
optional `outputFormat` (`api_reference`, `bug_workaround`, `migration_guide`
or `comparison`), and `sources` with unique `id`, HTTP(S) `url`, optional
`title` and excerpt `text`. Excerpts are capped at 16,000 characters each and
48,000 combined; the input file is capped at 96 KiB. This command has no tools,
does not fetch source URLs or inspect the workspace, and sends the supplied
excerpts only after showing the provider, sources and objective for confirmation
(or `--yes`). It validates the returned source IDs and writes only a new output
file. It needs Node and a model route, but not the native worker or VS Code.

```json
{
  "objective": "Compare the migration constraints in the supplied release notes",
  "outputFormat": "comparison",
  "sources": [
    {
      "id": "release-a",
      "url": "https://docs.example.org/releases/a",
      "title": "Release A",
      "text": "Paste a bounded source excerpt here."
    }
  ]
}
```

Relay settings use `CODINGAGENT_TRANSPORT`, `CODINGAGENT_ENDPOINT`, and
`CODINGAGENT_MODEL`; direct provider keys are read from `OPENAI_API_KEY` or the
variable named by `--api-key-env`. Extra gateway headers can be read from a
private JSON file (`chmod 600 headers.json` and pass `--headers-file headers.json`).
Keys are not accepted as command-line values. Each provider request has a 180
second timeout by default (`--request-timeout`) and retries up to twice
(`--max-retries`).
`review SESSION_ID` runs the independent Parallel Reviewer against the saved
goal, captured before/after file contents, recorded tool observations and
optional diagnostics from an editor-context JSON file. It sends bounded
reference data to the selected review model with no tools or write access, asks
before submission (or accepts `--yes`), and returns `approve` or `revise` plus
structured findings. A `revise` verdict exits with status 2. Without a
diagnostics file, live VS Code language-server diagnostics are unavailable.
Use `--review-endpoint`, `--review-model`, `--review-transport`,
`--review-api-key-env`, `--review-headers-file` and optional relay profile
flags to select a separate reviewer route; otherwise it uses the primary
route. `--diagnostics-file` accepts bounded JSON from the editor-context
collector. Diagnostic paths and messages are treated as untrusted reference
data and are restricted to workspace-relative paths.

`followups SESSION_ID` requests up to three context-grounded next prompts for
a completed session. It sends the same secret-screened, 24 KiB-bounded
transcript and local Git facts used by RabbitHole, using the saved session mode
and handoff role to select the Planning, Primary or Continuation route. The
command asks before sending, returns editable drafts, and does not change or
resume the session. GitHub pull-request and check facts are omitted by default;
`--include-pull-request` opts into a confirmed query through the local `gh`
CLI. Use `--planning-*` or `--continuation-*` to override those purpose
routes.

Plan mode uses the primary route unless you set `--planning-endpoint` and/or
`--planning-model`. The Plan route also accepts `--planning-transport`,
`--planning-api-key-env`, `--planning-headers-file`, `--planning-profile-id` and
`--planning-profile-revision`; corresponding `CODINGAGENT_PLANNING_*` environment
variables are supported. The independent review command also accepts a
separate `--review-*` route, with `CODINGAGENT_REVIEW_*` environment variables
for transport, endpoint, model, key-variable name, headers file and relay
profile identity. Agent Profile drafts, direct RAG source proposals and
`research synthesize` can
select the Research & RAG route with `--research-*` or
`CODINGAGENT_RESEARCH_*`; the specification draft command has its own
`--specification-*` route. Purpose routes fall back to the primary model when
no purpose-specific settings are supplied. Browser-login providers and the
editor's interactive response picker remain unavailable headlessly.
`--jsonl` sends structured event and result records to stdout and keeps prompts
and diagnostics on stderr. Sessions remain in the native worker's private
workspace state directory. Resume keeps the session's saved mode and permissions;
pass its executable allowlist again with `--allow-command` when needed.
`export` writes the native session JSON. `package` asks the native worker to
create RabbitHole's result ZIP, shows its destination and size, then requires
confirmation (or `--yes`) before copying it to a new path with private file
permissions. The archive includes session history and current snapshots of
changed readable files; it cannot restore deleted files or arbitrary command
side effects.
`tool SESSION_ID TOOL_NAME JSON` resumes a paused session with no pending model
turn only for that explicit native call and leaves it paused when the CLI exits.
`tool new TOOL_NAME JSON`
creates a dedicated session; writes still require `--allow-edits`, and commands
still require `--allow-commands` plus exact `--allow-command` values. Both forms
show the tool, arguments and effective permissions for confirmation. A completed
session cannot be reopened for direct tool calls.

`output SESSION_ID` lists the recorded command/script output jobs without
printing their contents. Pass a listed `JOB_ID` and optional `--stream`
(`stdout` or `stderr`), `--offset` and `--limit` to retrieve a bounded page.
Only job IDs recorded in that session are accepted; failed jobs default to
stderr when it has output.

`profile new ID NAME --output FILE` creates a blank portable Agent Profile.
`profile edit INPUT.json PATCH.json --output FILE` applies a bounded JSON patch
and writes a new validated profile file; its top-level `set` object may replace
identity fields, ontology terms, semantic workflow fields, constraints, preferred
resource IDs, run defaults, or the portable `configuration.settings` snapshot.
Settings are filtered through the same portable-setting and credential scrubber
used by the extension. Permission controls, MCP server configuration, and
machine-local adapter module paths such as `desktopAdapterPath` and
`workspaceBackendAdapterPath` are
excluded from profile snapshots. Unspecified sections are preserved. Neither command
changes VS Code settings or activates the profile. `profile validate`, `read`
and `instructions` inspect portable Agent Profile files. `profile draft` uses the Research & RAG route (or the primary route when
no research route is configured) with no tools, reads the local and global
resource catalog, and requires the native worker to be built. Pass
`--output` to create a new profile JSON file. `--profile PATH` adds validated
profile guidance and permission defaults to one new Build run; the usual run
approval and command allowlist still apply. It does not apply settings snapshots. `--attach PATH` adds a workspace file as untrusted
reference data, with the same bounded text, Office, PDF and media handling as
the editor attachment flow. Relative attachment paths resolve from the selected
workspace. `--editor-context-file PATH` supplies a bounded snapshot in the
`codingagentlib/vscode-editor-context/v1` format, including workspace-relative
open-document paths, active selection positions, optional selected text and
diagnostics, plus active-document language-server symbols and cursor references,
definitions, type definitions and implementations. **RabbitHole: Export Editor Context for CLI** captures live
diagnostics, open-document metadata and the active selection to a reviewable
JSON file. For a dirty active editor it asks separately before including up to
64 KiB of the in-memory buffer. You can also select up to four additional open
dirty buffers; each is capped at 32 KiB and their combined text at 128 KiB. The
CLI accepts the exported file with
`--editor-context-file`; `@selection`, `@problems`, `@symbols`, `@references`,
`@definition`, `@typeDefinition`, `@implementation`, `@buffer` and `@buffers`
add the matching untrusted context to a run. The same language-server mentions
work in VS Code chat. Symbol outlines and each location list are limited to 100 entries. Supplied selection text is capped at
16 KiB, the active unsaved buffer at 64 KiB, and up to four explicitly selected
additional dirty buffers at 32 KiB each / 128 KiB total. Other source text is
omitted unless you attach it separately. The snapshot is reused unchanged for each model step in that run,
so refresh it when editor state changes. For per-turn refresh, **RabbitHole:
Start Live CLI Editor Context Sync** creates an owner-only temporary snapshot
and updates it when editor, selection or diagnostics change. The CLI reloads it
for each model turn with `--editor-context-file PATH --live-editor-context`.
Live sync includes up to 80 diagnostics, 30 document paths, 100 active-document
symbols, 100 cursor references, 100 definitions and 16 KiB of active selection. Language-server
requests wait at most 1.5 seconds. An active dirty buffer is included only after a separate choice and
is capped at 32 KiB. Stop with **RabbitHole: Stop Live CLI Editor Context Sync**;
the temporary snapshot is removed. For direct headless queries, use
`language-server COMMAND --allow-command COMMAND --path FILE --method METHOD`
with a language-server executable explicitly allowlisted and confirm the exact
command/request before it starts. It supports document symbols, definition,
type definition, implementation, references, hover and workspace symbols, with
a 1 MiB source cap, a 60-second maximum request timeout and a 256 KiB result
cap. It never uses a shell and
does not apply edits or open documents. Webview interactions remain unavailable.

For example, the file can contain:

```json
{
  "format": "codingagentlib/vscode-editor-context/v1",
  "activeEditor": {
    "path": "src/main.js",
    "selection": {
      "start": { "line": 12, "column": 1 },
      "end": { "line": 18, "column": 1 },
      "text": "function handleRequest(input) {\n  return input.trim();\n}"
    }
  },
  "openDocuments": [{ "path": "src/main.js", "language": "javascript", "dirty": false }],
  "diagnostics": [{
    "path": "src/main.js",
    "severity": "warning",
    "message": "Unused variable",
    "range": { "start": { "line": 14, "column": 7 }, "end": { "line": 14, "column": 12 } }
  }]
}
```

`agents`, `skills`, `workflows` and `resources` manage workspace personas,
skills and workflow sources plus the extension-global resource library. Find the
global storage directory by choosing **Open global file** in Agent Resources;
pass its containing directory with `--global-storage` (or set
`RABBITHOLE_GLOBAL_STORAGE`). Saves and removals use the same SHA-256 revision
checks as the editor. Resource writes require a terminal confirmation or
`--yes`. `workflows prompt` prints an inert prompt draft; pass `--output
DRAFT.md` to write a new draft file for review. It does not run the workflow or
make a model request. `workflows validate ID` returns structural errors,
warnings and dependency layers for a saved native or n8n workflow; it exits
with status 2 when invalid and does not start a worker or contact a model.
`workflows run ID [--input INPUTS.json] [--goal CONTEXT]`
validates a native visual workflow and starts a built-in Coding Agent session
in Build mode from its ordered steps, conditions, failure policies, arguments
and typed inputs. This is model-directed and uses the ordinary run approval,
session permissions and audit history. The model receives the graph as bounded
instructions; the CLI does not run a separate workflow step scheduler. A
supplied `--tool-name` list must
include each referenced MCP tool and limits the tools exposed to that run. For
MCP-backed steps, select each connected server with repeatable `--mcp
CONNECTION_ID` and pass `--allow-commands`; every proposed MCP call still
requires its own interactive review, even with `--yes`. It does not start the
deterministic relay workflow engine. `workflows export ID
--output FILE` writes a saved JSON workflow to a new file. `workflows save-n8n ID FILE` imports or replaces a
validated n8n workflow JSON resource in project or global storage; updates use
`--expected-hash` from `workflows list`, and project replacements also pass its
listed `--source-path`. The saved resource remains inert until explicitly
published. Native workflow graph changes can use the
declarative `workflows edit` operation file described above. `workflows
publish-n8n ID` publishes a saved n8n JSON resource using
`--n8n-api-base URL` (or `RABBITHOLE_N8N_API_BASE`) and the API key from
`RABBITHOLE_N8N_API_KEY` (or the variable named by `--n8n-api-key-env`). It
defaults to an inactive draft; pass `--active` to request activation. The
publish requires terminal confirmation or `--yes`, and saves the returned
remote ID back to the selected resource with a revision check. The command
needs neither the native worker nor a model. The endpoint must use HTTPS, except
localhost HTTP, and credentials are never saved. A
remote publish can succeed even if a concurrent local edit prevents saving its
ID; the error includes the remote ID in that case. `workflows run-relay ID`
executes a saved native tool workflow through the local Suite relay. It reads a
JSON object from `--input PATH`, uses `--relay-url URL` or
`RABBITHOLE_RELAY_URL` (default loopback), and verifies that the relay's
configured workspace matches `--workspace`. The relay preflights the workflow
revision and permissions, then the CLI displays the inputs, steps, tool
permissions and relay command-policy note before confirmation or `--yes`.
Workflow commands use the relay's own allowlist; CLI `--allow-command` options
do not change that policy. The command needs neither the native worker nor a
model, and returns an audit session ID. Ctrl-C cancels execution and returns
status 130 after recording the partial audit. `resources sources discover`
and `fetch` use the bounded public HTTPS
source client; fetched files remain drafts until explicitly saved. The separate
`mcp` group manages explicit Streamable HTTP and stdio connections, lists and
refreshes their tools, and offers direct reviewed calls. MCP credentials live
under a private `--mcp-storage` directory (or `RABBITHOLE_MCP_STORAGE`), separate
from VS Code SecretStorage and `--global-storage`; pass them in a private
connection JSON file with mode 600. Connection and discovery commands show a
summary before connecting. A run must name each server with repeatable
`--mcp CONNECTION_ID`, have command permission, and approve the discovered tool
schemas before exposing them to the model. Every model-proposed MCP action then
requires a separate interactive confirmation, including when the run used
`--yes`. `--allow-commands` supplies the common command permission required by
MCP; when no `--allow-command` values are given for an MCP run, native terminal
tools stay hidden. Add exact `--allow-command` values only when the run also
needs local executables. Direct `mcp call` likewise requires `--allow-commands`.

The CLI currently covers coding runs, saved sessions, metadata-only Agent Trail export/integrity checks and explicitly launched digest-pinned offline Docker agent commands, native tool discovery,
explicit native tool calls, independent saved-session review, bounded supplied
editor-context snapshots, selected HTTP/stdio MCP connections and per-call
review, active RAG search, local RAG source staging, no-tools model/relay
chunking proposals and confirmed indexing,
profile files and attachments, and Agent Resources/workspace resource
operations. The remaining extension surfaces and their command groups are tracked in the
[headless CLI specification](https://github.com/BDUG/rabbithole/blob/main/specs/VSCODE-CLI-SPEC.md).

Assistant result cards render a safe Markdown subset for headings, lists,
blockquotes, tables, links, emphasis and fenced code. Rendering builds DOM nodes
and treats raw HTML as text. Live and reopened completion cards show reported
verification separately from runtime command results, verification freshness,
action checks and acceptance evidence when those fields are available.

Enter `/goal <task>` to run in Build mode with a 500-step budget and autonomous uncertainty resolution. Goal mode is saved with the session and remains active when it resumes. If the model proposes asking you a question, RabbitHole retries the same step up to three times with instructions to inspect available evidence and choose the safest useful permitted path. It pauses without presenting that question if no safe next action is found. Run approval, edit and command permissions, executable allowlists, guardrails, and verification still apply.

### Paused-session answer drafts

When a saved Coding Agent session is waiting for an answer, **Ask AI to suggest an answer** uses the selected session provider and bounded, secret-redacted transcript in a separate request with no tools. RabbitHole puts the proposed reply in the composer for review and editing. It does not answer or resume the session; choose **Resume / send follow-up** and complete the normal run approval to continue. The action is unavailable for web-only providers.

The Multiplexer **Answer question** prompt offers the same kind of AI draft using that task's configured model and saved session. The response is editable and remains a draft until accepted, after which the normal run approval still applies. Paused, failed and interrupted built-in tasks also offer **Ask AI to suggest a resolution** and the temporary **Resolution dialog**; these use bounded saved-session context without tools or board writes. Only an explicit resume action submits a reply. Web-only providers do not support these actions.

After a completed saved-session turn, RabbitHole can suggest up to three context-grounded next prompts, each up to 600 characters. The composer shows compact suggestion tiles; hover or focus exposes each full prompt. Suggestions stay visible beside an existing composer draft. Press Tab to preview and select one; further Tab presses cycle suggestions, and clicking a tile previews it directly. Preview temporarily replaces the draft; Ctrl/Cmd+Z restores the text that was there before preview. Press Return to accept the suggestion as an editable draft, then Return again to send it through the normal session flow. Completed-session suggestions are stored in VS Code workspace state and return when that same completed session is reopened, including after an editor restart. If a completed session has no saved suggestions, **Suggest next steps** offers an explicit way to request them; reopening never triggers a provider request by itself. Starting another turn invalidates the previous suggestions. Suggestions never send automatically. The extension requests them with a separate no-tools model call using the saved session mode and handoff role to select the matching Planning, Primary or Continuation purpose model. It uses a secret-redacted session transcript bounded to 24 KB, preserving the original goal, user turns and open assistant questions before filling remaining space with recent events. It adds read-only local Git branch/change facts and, when GitHub CLI can answer without prompting, bounded pull request and check status. Missing host data remains explicitly unknown. The model is instructed to make each prompt self-contained and actionable, ground file/command/test references in supplied evidence, and return no suggestions when there is no useful next step. Unsupported routes and unavailable context produce no suggestions.

The same capability is available in the headless CLI as `followups SESSION_ID`.
It asks before sending the bounded context, returns editable drafts, and leaves
the session unchanged. GitHub pull-request/check facts are included only with
the explicit `--include-pull-request` option.

For coding-agent skills, RabbitHole retrieves relevant skills from the default browser-agent profile when the local suite server is running at `http://127.0.0.1:8000`. Set `codingagent.skillsCatalogUrl` to another loopback suite-server URL if needed. The extension also bundles all 78 skills in the server-seeded browser-agent profile for offline use, from pinned MIT source revisions. It selects up to four prompt-relevant skills within the context budget, falling back to the six core planning, verification, debugging, test-driven-development, security, and frontend skills when no description matches. The checked-in snapshot includes source attribution, revision and content hashes; check it with `node scripts/sync-codeix-default-skills.cjs --check` from `codingagentlib/vscode`, or refresh it with `node scripts/sync-codeix-default-skills.cjs` after reviewing the seed's pinned source licenses. A live profile takes precedence when available; search results are resolved to hash-pinned document text through the catalog read API, and the bundled skill text is used if the catalog cannot be reached. Both paths enforce the UTF-8 context-byte limit; skill text is reference context, and workspace-local skills continue to work independently. Selected shared skill names appear in the run approval summary before inference, and the same bounded skill text is included for built-in Chat and Multiplexer runs. Delegated child agents inherit the selected run’s skill guidance while receiving their own persona and no added permissions. Skill instructions do not grant tools or permissions.

Revision-pinned browser-agent skills stay distinct from workspace skills in the Multiplexer task editor. Before approval, the extension reads each exact catalog ID with its SHA-256 content hash; changed or unavailable pins fail closed. Saving the task retains those references, and unchecking a pin removes it. Flow JSON exports omit provider credentials.

The extension checks Workspace Trust and uses the native executable allowlist and per-session permissions. Commands execute with the extension host account's OS permissions; the allowlist is not an OS sandbox. File tools reject traversal, symlink paths and private runtime directories. Unsaved edits in open workspace documents pause model actions so they can be saved before retrying; external processes can still modify files. Use Git/backups for recovery, especially for command side effects.

Guardrails run around provider traffic and proposed actions. RabbitHole redacts
common API tokens, bearer values, private-key blocks and values stored under
credential-like field names from model requests, model responses and
user-visible notifications, and blocks common destructive command forms before
action review or execution. Native session receipts retain the underlying user
and tool data for audit, so protect the workspace runtime directory. These
bounded rules supplement Workspace Trust, run approval, tool permissions and
command allowlists; they do not sandbox processes.

## Multiplexer relay profiles

Built-in Multiplexer tasks use enabled profiles reported by the local Suite relay (`/api/health`); each request pins the chosen `profileId` and current profile revision so the relay owns the upstream model and credentials. Team planning uses the relay active profile for all three planning rounds. External CLI tasks keep their own provider behavior. Use **Migrate models to relay profiles…** in Multiplexer More tools to map existing built-in tasks; the wizard previews the task count and clears per-task model overrides after confirmation. This does not change RabbitHole's Coding Agent provider settings.

## Settings and storage

### RAG Integrations view

Open the **RAG Integrations** Activity Bar view or run **RabbitHole: Open RAG Integrations**. It manages multiple named connection profiles for each of Qdrant, Pinecone, Weaviate, Chroma, Milvus, pgvector, Elasticsearch, OpenSearch, LanceDB and FAISS. The generic native `rag_search` tool still uses one active provider at a time; **Activate provider** switches that existing Coding Agent connection and enables research plus generic RAG search. Every configured saved connection also appears in **Agent Resources → Tools** as its own read-only `rag_search_<provider>__<connection-id>` tool. Each connection tool is bound to the saved endpoint, collection and namespace; its schema does not accept a replacement endpoint or provider. Use the per-tool global switch in Agent Resources to enable or disable it across workspaces. API keys entered in this view are stored in VS Code SecretStorage and isolated by connection ID and endpoint origin. Profile retrieval and embedding keys are loaded into the worker for a run, removed from its runtime configuration when the run ends, and redacted from configuration inspection. Existing `codingagent.research.rag.apiKey` settings are migrated to SecretStorage when their provider is activated.

RAG search treats retrieved text as untrusted reference material. The view configures endpoint, collection/index, namespace, search mode, result count, score threshold and an optional OpenAI-compatible embedding endpoint/model. Retrieval, content-management and content-write embedding keys are stored separately in VS Code SecretStorage; native agent retrieval uses the retrieval key. The content endpoint and content key are optional and default to the provider endpoint and retrieval key; the content-write embedding key also defaults to the retrieval key. Provider record pages can be reduced from 100 to 10 records to fit large chunks within the 4 MiB response limit; requests time out after 30 seconds.

**Manage provider records** can browse, edit, create and delete records in Qdrant, Pinecone, Weaviate, Chroma, Milvus, Elasticsearch and OpenSearch using their HTTP APIs. Pinecone browsing requires a serverless index. Qdrant, Pinecone, Chroma and Milvus writes need the configured embedder; Weaviate can use a server-side vectorizer. Milvus direct writes expect a numeric `id` primary key, a `vector` field, and `title`, `text`, `content` and `source` fields; the selected namespace is treated as a partition. Edit/save and staged-source writes require explicit button actions; deleting a remote record opens a confirmation dialog.

pgvector, LanceDB and FAISS use **HTTP gateway adapter** mode by default because they do not share a standard JSON HTTP CRUD API. pgvector is a PostgreSQL extension, FAISS is a library, and LanceDB REST writes use Arrow IPC. A gateway must implement `POST /records/list`, `/records/upsert` and `/records/delete` on the separate content endpoint. List requests include `{ provider, collection, namespace, limit, cursor }` and return `{ records: [{ id, title, text, source, metadata }], nextCursor }`; upsert requests include `records` (with optional numeric `vector` arrays), and delete requests include `ids`. Gateway authentication uses the content-management API key as a Bearer token. Gateway code must enforce provider-side authorization and use parameterized database operations.

The **Content Preparation** panel keeps editable source copies in private VS Code extension storage for the selected workspace. **Add files or folders** reads local UTF-8 text files only; it skips symlinks, generated/dependency directories, unsupported formats and files larger than 800 KB, and stages at most 100 sources of 200,000 characters each within the 8 MiB library limit. Folder discovery is capped at 5,000 candidates. No imported file is executed. Staged entries retain a workspace-safe display path and a private hash of the source path so later imports refresh the same source.

Choose one or more saved connections under **Index into**; this selection is independent of the single active provider used by `rag_search`. **Ask Coding Agent to propose** sends bounded excerpts (up to 18,000 characters per file and 42,000 characters per analysis batch) to the configured Research & RAG model. It has no tools and returns per-file strategy, size, overlap and rationale. Markdown headings, code declarations and paragraphs are split deterministically by the host; model output never supplies chunk text or boundaries. Review and accept the proposal before previewing or indexing. Changed sources invalidate their saved proposal. The fallback character chunk settings remain available without model advice.

Selecting **Run read-only workers on the local Suite relay** creates one read-only relay Coding Agent session per analysis batch, with edits and commands disabled and no tools supplied to the model request. A modal confirmation explains that selected excerpts are sent to the relay and retained in its session history. Worker sessions are saved by the relay; cancelling or failing analysis requests cancellation and does not index content. Direct model analysis uses the configured Research & RAG model without creating a relay session.

**Index selected sources** builds stable-ID chunks once and upserts them sequentially into each selected configured database profile after a modal confirmation. A later provider failure does not roll back earlier writes; the error identifies completed destinations and no target is automatically retried. Repeating an index replaces records with the same IDs, while obsolete chunk IDs remain and can be removed from the provider-record list. Deleting a staged source does not delete remote chunks. Export creates a provider-neutral JSONL bundle and does not write to a database. Generic and profile-bound agent search tools remain query-only; retrieved content is untrusted reference data.

### Shared database for RabbitHole and the Agent Multiplexer

Run **RabbitHole: Configure Shared Database** from the Command Palette and
select Qdrant, Weaviate, OpenSearch, Elasticsearch or SurrealDB. SurrealDB uses
the schema-owned `workspace_record` table; configure its namespace and database
as well. The database-backed VS Code filesystem is an opt-in editor path: use
**RabbitHole: Migrate Local Data**, then **RabbitHole: Open Database-Backed
Workspace**. It commits editor writes before updating the local mirror.
Terminals and external processes remain local-first, and cross-install writes
have no atomic fencing. The wizard validates the endpoint and initializes the
versioned record schema; Qdrant servers must be
version 1.17 or newer and Weaviate servers 1.20 or newer. Qdrant writes use
strong ordering and all-replica reads; Weaviate object operations request
`consistency_level=ALL`. Remote endpoints require
HTTPS; credentials are kept in VS Code SecretStorage. Use the same tenant and
workspace IDs on every install that should collaborate. Those IDs partition
records but are not an authorization boundary: restrict each credential with
provider-side collection/index or database permissions. Configurator-created
SurrealDB users receive the database `EDITOR` role, which can read and edit all
logical tenant/workspace records in that database; use separate databases for
separate access boundaries. Shared-store credentials are scoped to the provider
and endpoint origin in SecretStorage; SurrealDB credentials also include the
namespace and database, so a token is not reused for another database. Immutable board
revisions detect stale or concurrent updates; if two installs edit from the
same parent revision, saving stops and preserves both revisions for conflict
resolution. OpenSearch and Elasticsearch writes wait for search visibility
before read-back, so each immutable record can add refresh latency.
To run the bundled local service, choose **Relay + SurrealDB** in the
Configurator's **Runtime Profiles** tab, then create a per-user database token
there and paste it into this wizard. Tokens last 30 days and can be renewed
with the same database username and password. The schema is deployed during service
startup and checked by the wizard. Multiplexer task definitions are stored in
shared board records; task worktree files and runtime/session state use
task-derived workspace partitions in the same database. For other machines,
configure a separately hosted HTTPS SurrealDB endpoint and provision its users.
The Evals tab stores shared suites and run reports in the v3-only
`multiplexer_evaluations` record. Its additive v3 manifest keeps immutable v1
and v2 manifests readable; concurrent suite edits remain visible as conflicting
heads and block further writes. Local suites are not silently copied into
shared storage.
After connecting, the Extend Wizard offers **Migrate local work now** or
**Migrate later**. The first choice enters the same migration preview and
explicit confirmation flow as **RabbitHole: Migrate Local Data**; it does not
start copying until that second confirmation. Existing local files are
retained, and the migration journal supports reviewing and resuming interrupted
work.
Running Multiplexer tasks record their owning VS Code host session. Reopening
the shared board does not mark a task from another window or previous host
session interrupted. To recover a stale or older task with no owner ID, first
verify its host has stopped, then use
**Mark interrupted**; that action updates the board but cannot terminate remote
processes or undo their writes.

Use **RabbitHole: Migrate Local Data** to copy the current workspace's task
board, saved sessions, workspace source files, project memory, native worker
state, follow-up suggestions, reusable browser flows and ready task worktrees. Before writing, the
command previews file count and total bytes; project files such as `.env`,
agent prompts, scripts, skills, workflows and receipts are included. Git
metadata, active locks and temporary files are excluded. It records source
fingerprints and per-partition progress in an immutable migration journal,
verifies copied revisions and retains local files. Interrupted runs require an
explicit resume confirmation; changed source snapshots are reported for review.
A create-only database lock serializes migration attempts across installs; a
stale lock requires confirmation that its previous owner has stopped. Migration
enables shared mode only after every partition and the final source fingerprint
are verified. A failed migration keeps local-only mode when it was local before
the migration; completed database batches remain available for an explicit
resume. Migration does not provide an atomic cutover.
Weaviate shared storage requires filterable tenant/workspace/identity fields and
a filterable `contentHash`; older classes need an operator-managed reindex or
versioned-class migration, verified before the extension can write. Lock
recovery uses a tenant-scoped exact-match batch delete when that schema is
available.
When shared mode is configured, an absent remote Multiplexer board is treated
as an empty shared board; the private local board is not silently loaded.
An absent remote follow-up record likewise does not expose private local
suggestions. Migrate Local Data snapshots both local sources before remote state
is loaded, then imports the board, follow-ups and the rest of the install's work.

Use **RabbitHole: Open Database-Backed Workspace** after migration to open the
workspace through the `rabbithole-db` filesystem provider. VS Code reads then
come from shared revisions, and editor writes commit and verify a database
revision before the local mirror is updated. **RabbitHole: Open Local Workspace
Mirror** returns to the ordinary filesystem. Both commands require RabbitHole
and Multiplexer runs to be stopped. Terminals and external processes still use
the local mirror and synchronize after changes; this mode does not intercept
absolute paths or provide cross-install writer fencing. RabbitHole report exports
and Multiplexer JSON exports selected inside the shared workspace also commit
before updating the mirror; destinations outside the workspace remain regular
user-selected files. Exports cannot target excluded Git metadata or private
runtime paths. File renames commit through a shared change set. Folder renames
are not supported in the database-backed Explorer; switch to the local mirror
to rename folders, then let workspace sync capture the changes.

Use **RabbitHole: Sync Shared Workspace Now** to drain pending filesystem
captures, commit changed files in bounded batches, and pull current revisions
for the open workspace, RabbitHole runtime, project memory, saved browser flows,
ready Multiplexer task worktrees and their runtime state. This explicit action
syncs ready task worktrees even when the active profile selects local storage.
It reports unresolved file conflicts and
leaves local bytes available when a database request fails.
A differing remote revision is
reported as a conflict. Use **RabbitHole: Resolve Shared Workspace Conflict**
to choose the local copy or one of the preserved database revisions. For task
boards, the command can merge concurrent changes to different task IDs from
their nearest common saved revision; edits to the same task remain an explicit
choice between saved board revisions. Follow-up suggestions for different
task IDs can also merge; competing suggestions for the same task and session
conflicts are resolved by choosing a saved revision.
Disabling database mode retains both copies.

This integration covers the Multiplexer task board, RabbitHole sessions,
opened-workspace files, project memory, prepared task worktrees, native worker
state and follow-up suggestions. Native `write_file`, `replace_text`,
`apply_edits`, `apply_patch` and `delete_file` actions append and
read back an immutable database revision before changing the local editor
mirror. Project-memory saves and deletes use the same database-first commit
boundary. Concurrent edits preserve both revisions and stop the write.
Multiplexer follow-up suggestions also verify their shared revision before
refreshing the local cache; failed shared commits do not persist a newer local
copy.
Managed script writes/deletes and revisioned native worker skill/workflow/tool
saves also commit their file revisions before updating the runtime or workspace
mirror. The Coding Agent's user-global resource library remains in its VS Code
global-storage JSON file and is independent of this workspace database.
Shared workspace and runtime data refresh before each model request and action;
visible conflicts pause the run until resolved. This does not provide atomic
cross-provider fencing. Shared mode records `workflow_run` status in the
database-checkpointed session; workflows containing local file-writing or
process steps are rejected because nested native execution cannot commit those
steps through the host mediator.
Reusable Multiplexer browser flows use a separate workspace database namespace
when shared mode is enabled. Saving, deleting and archive replacement commit
before updating the extension-storage mirror; list and replay refresh from the
shared head and stop on conflicts. Migration previews and imports local browser
flows as a journaled partition. Typed text is never persisted in a flow.
Multi-file patches append immutable file revisions and expose them together
through a read-back-verified `workspace_change_set` marker before the local
mirror is updated. Incomplete change sets stay hidden from pulls. This gives
the supported agent patch tool one visible commit point, although it does not
provide provider-level compare-and-set or atomic local filesystem replacement.
RabbitHole checkpoints its
session to the shared database before model work and after each completed tool
action; append-only snapshots reuse committed event pages. With shared mode
enabled, the Rust worker reads legacy local sessions but keeps new session
writes in memory. A failed checkpoint pauses the run before another action
without writing the new snapshot to the local session directory. Session
follow-up suggestions are included in those shared session revisions; the
workspace-state copy is only a local display cache, and migration imports it
with the session.
restore checks remote revision conflicts and imports a remote session when no
local copy exists. The opened workspace remains a local working mirror. Native
file tools and one-shot `run_command`, `run_script`, `nodejs` and `python3`
actions commit detected regular-file changes before updating that mirror.
Command staging starts from the synchronized database mirror (Git metadata is
copied locally); detected workspace changes are committed as database change
sets before materialization. Session memory findings and scratchpad mutations
also use database-backed runtime files. Commands run in a temporary workspace copy and their retained output is stored
through the runtime database mirror. They are still host processes, not an OS
sandbox: absolute paths or external resources can bypass the staging boundary.
Interactive child-process tools, reusable-tool execution and project-knowledge
tools are hidden and blocked in shared mode because their native paths write
outside the database mediator. The agent `package_results` tool is also hidden;
the user-facing **Export result ZIP** command stores the ZIP in shared runtime
storage before exporting it, and commits it database-first when the selected
destination is inside the workspace.
Shared-mode workflows containing file-writing or process steps are rejected;
read-only workflows remain available. In shared mode, external Multiplexer CLI
tasks run in a separate temporary Git worktree. Their file changes commit to
the database before they are pulled into the task worktree; a failed commit
retains the staged worktree for recovery. A detached run that outlives VS Code
is reconciled after its process is confirmed stopped; an interactive terminal
stage is also recovered after the terminal ends. Git metadata remains local,
and the CLI still runs as the host user without an OS sandbox. In a normal `file` workspace, editor writes still reach the local mirror before
watcher synchronization; the optional `rabbithole-db` filesystem mediates editor
writes first. A small
set of extension-only artifacts remains local. Watcher
events from a burst of file writes are grouped after every captured file has
a stable snapshot, then committed in bounded database change sets. A later
batch failure retains earlier committed batches and local bytes for retry.
Files above the 64 MiB per-file limit are skipped by background capture with a
visible status; the explicit migration preview still fails and identifies an
over-limit source file so the migration scope is clear.
Selected task-diff hunk adoption previews regular-file results in a temporary
Git worktree, commits those bytes as a shared change set, and then updates the
base Git index. Task branch merges prepare a no-fast-forward merge in a detached
worktree, commit its changed files as one shared change set, then update the
local base branch and index to that merge commit. Git refs/index/history remain
local, and a Git failure after the remote commit needs local Git recovery; the
database change set remains available.
Provider behavior and multi-install concurrency are not
production-qualified. See [the shared workspace store
contract](https://github.com/BDUG/rabbithole/blob/main/specs/REMOTE-WORKSPACE-STORE-SPEC.md) for the planned invariants
and current limits. Weaviate shared-store collections require native
multi-tenancy, with reads scoped in the database to a deterministic tenant per
tenant/workspace pair; existing non-multi-tenant collections require migration
to a new collection. All adapters create immutable revision records. Qdrant and
OpenSearch/Elasticsearch have a single-record conditional coordination-head
primitive, and Multiplexer board writers use it to identify the authoritative
board revision. Workspace-file, session and other shared-record paths do not
advance that head, so there is no complete shared-workspace writer fence.
Weaviate retains the legacy append and graph-conflict path. Provider visibility
and multi-install behavior are not production-qualified; treat this as
conflict-preserving collaboration, not production-grade multi-writer
serialization.

| Setting | Default | Purpose |
| --- | --- | --- |
| `codingagent.endpoint` | `http://127.0.0.1:8000/api/chat` | Primary model endpoint. Defaults to the suite relay; HTTPS direct URLs and loopback HTTP are supported. |
| `codingagent.model` | `gpt-4.1` | Model/deployment for OpenAI-compatible transport. |
| `codingagent.transport` | `relay` | `relay`, `openai` or browser-based `web`. The default requires the local suite relay; direct and web modes do not. |
| `codingagent.headers` | `{}` | Up to 20 extra single-line headers for direct and relay requests, including API gateway credentials. Reserved transport headers are rejected. Values are plaintext in VS Code settings; per-role overrides accept the same map. |
| `codingagent.allowedCommands` | `["node", "npm", "bash", "sh", "python", "python3"]` | Trusted executable names/paths, separate from per-run command approval. |
| `codingagent.skillsCatalogUrl` | `http://127.0.0.1:8000` | Loopback server used to retrieve live skills from the default browser-agent profile; bundled defaults remain available offline. |
| `codingagent.sharedStore.enabled` | `false` | Enable shared board, session, project memory, follow-up, workspace-file, managed-script, skill, workflow, reusable-tool and task-worktree storage (implementation preview; see qualification limits below). Configure it with **RabbitHole: Extend Wizard** so the database is checked before sharing is enabled. |
| `codingagent.sharedStore.provider` | `qdrant` | Qdrant, Weaviate, OpenSearch, Elasticsearch or SurrealDB. Use **RabbitHole: Extend Wizard** to choose a provider, validate the connection and save its credential in VS Code SecretStorage. |
| `codingagent.sharedStore.endpoint` | `""` | Database HTTP endpoint root, without a path prefix, embedded credentials, query or fragment. Remote endpoints must use HTTPS; HTTP is accepted only for localhost. |
| `codingagent.sharedStore.collection` | `rabbithole_workspace` | Database collection or index for versioned workspace records. OpenSearch and Elasticsearch names must be lowercase; SurrealDB always uses the fixed `workspace_record` table. |
| `codingagent.sharedStore.namespace` | `main` | SurrealDB namespace. Use the same namespace on every install sharing this workspace. |
| `codingagent.sharedStore.database` | `main` | SurrealDB database. Use the same database on every install sharing this workspace. |
| `codingagent.sharedStore.tenantId` | `""` | Stable opaque tenant ID shared by collaborating installs. It partitions records but does not grant access; enforce permissions with the database user. |
| `codingagent.sharedStore.workspaceId` | `""` | Stable opaque workspace ID shared by collaborating installs. It partitions records but does not grant access; enforce permissions with the database user. |
| `codingagent.maxSteps` | `500` | Pause interval, 1–500 planning steps. |
| `codingagent.includeDiagnostics` | `true` | Include fresh workspace diagnostics and editor metadata after run/resume approval. Changes apply on the next run/resume. |
| `codingagent.diagnosticsLimit` | `80` | Maximum diagnostics per turn, 1–200. Errors first; omission counts reported. |
| `codingagent.requestTimeoutSeconds` | `180` | Total model timeout per planning turn, including retry waits, 5–1800 seconds. |
| `codingagent.verificationCommands` | `[]` | Exact commands whose fresh successful native receipts are required for complete. Reviewed at run/resume approval. |
| `codingagent.compactHistory` | `true` | Select a retrievable model-history view while preserving the native audit. |
| `codingagent.historyBudgetCharacters` | `80000` | Soft history JSON-character budget, 8,000–500,000; preserved records may exceed it. |
| `codingagent.maxModelRetries` | `2` | Additional temporary-failure model attempts, 0–3; never tool retries. |
| `codingagent.multiplexerTaskTemplates` | `[]` | Up to 50 bounded, machine-global built-in task configurations. Creating one in a workspace makes a fresh draft; it never starts a task or carries workspace prerequisites, worktrees, sessions or results. |

### Remaining contributed settings

These settings are also available through VS Code Settings. Use **RabbitHole:
Configure Model Provider** for model-role configuration when possible; it stores
entered keys in SecretStorage and validates supported transports.

| Setting | Default | Purpose |
| --- | --- | --- |
| `codingagent.sharedStore.editorFilesystem` | `false` | Open the workspace through the database-backed filesystem. Editor reads use shared revisions and editor writes commit before updating the local mirror; terminals and external processes remain local-first. |
| `codingagent.apiKey` | `""` | Legacy direct-provider key setting. It is plaintext in VS Code settings; prefer the provider setup command and SecretStorage. |
| `codingagent.executionMode` | `build` | Default mode for new runs: `build` or read-only `plan`. |
| `codingagent.allowEdits` | `false` | Whether new runs may request file edits. Run confirmation is still required. |
| `codingagent.allowCommands` | `false` | Whether new runs may request commands from the explicit allowlist. Per-run and per-action review still apply. |
| `codingagent.maxInputCharacters` | `64000` | Maximum task prompt length in the Chat composer. |
| `codingagent.handoffMode` | `shadow` | Primary-to-continuation handoff mode: `off`, `shadow` or `auto`. A continuation role must be configured. |
| `codingagent.modelCollaboration` | `{mode:"off", members:[]}` | Optional adaptive/always solver and critic discussion; members reference existing purpose routes and never contain credentials. |
| `codingagent.decisionMode` | `auto` | Decision-model behavior: `auto`, `off`, advisory `assist` or pre-execution `gate`. |
| `codingagent.decisionModel` | `{}` | Optional separate decision-model endpoint, model, transport and relay profile. |
| `codingagent.parallelReviewer` | `auto` | Parallel reviewer behavior: automatic after Build, on-demand `manual`, or `off`. |
| `codingagent.reviewerModel` | `{}` | Optional separate parallel-reviewer endpoint, model, transport and relay profile. |
| `codingagent.purposeModels` | `{}` | Optional model overrides for planning, review, research, specification, decision, judge, continuation and detector roles. |
| `codingagent.inputModalities` | `["text"]` | Declares the primary model's supported inputs; it does not add provider capabilities. |
| `codingagent.handoffContinuation` | `{}` | Continuation-role endpoint, model, transport and declared input modalities. Use the provider setup command for credentials. |
| `codingagent.handoffDetector` | `{}` | Handoff-readiness evaluator endpoint, model, transport and declared input modalities. Use the provider setup command for credentials. |

Example: use the configured Planning model as a solver and the configured Review
model as a critic. Both purpose routes must already be set up through **Configure
Model Provider**; the collaboration setting stores no endpoints or keys.

```json
"codingagent.modelCollaboration": {
  "mode": "adaptive",
  "maxConsultations": 2,
  "interval": 5,
  "members": [
    { "purpose": "planning", "role": "solver" },
    { "purpose": "review", "role": "critic" }
  ]
}
```

The host records policy and discussion events in the native session. Replies are
untrusted advice; they cannot execute tools, grant permissions or count as
verification. Provider errors are recorded and the coordinator continues with
available feedback. Stop cancels active advisor calls with the run.
| `codingagent.research.enabled` | `true` | Enables the isolated web-search, web-fetch, RAG-search and research-summary tools. |
| `codingagent.research.maxToolCalls` | `5` | Maximum iterations in a bounded research loop; hard cap is 15. |
| `codingagent.research.maxChars` | `12000` | Character ceiling for focus-aware web and RAG result truncation. |
| `codingagent.research.targetStack` | `""` | Optional language, framework and version context appended to research queries. |
| `codingagent.research.rag.enabled` | `false` | Enables database retrieval during research when a provider is configured. |
| `codingagent.research.rag.provider` | `qdrant` | Retrieval backend: Qdrant, Pinecone, Weaviate, Chroma, Milvus, pgvector, Elasticsearch, OpenSearch, LanceDB, FAISS or custom. |
| `codingagent.research.rag.endpoint` | `""` | HTTP(S) endpoint for the configured research database. |
| `codingagent.research.rag.collection` | `default` | Collection, index, class or table queried by research retrieval. |
| `codingagent.research.rag.namespace` | `""` | Optional provider namespace or partition. |
| `codingagent.research.rag.searchMode` | `hybrid` | Retrieval strategy: `hybrid`, `dense`, `sparse` or `rerank`. |
| `codingagent.research.rag.topK` | `5` | Maximum chunks returned for each retrieval query. |
| `codingagent.research.rag.minScore` | `0` | Minimum similarity score from 0 to 1 for returned chunks. |
| `codingagent.research.rag.embeddingEndpoint` | `""` | Optional OpenAI-compatible embeddings endpoint for dense-vector queries. |
| `codingagent.research.rag.embeddingModel` | `""` | Embedding model name sent to the configured embeddings endpoint. |
| `codingagent.research.rag.allowLocalhost` | `true` | Allows private and loopback RAG endpoints; cloud metadata addresses remain blocked. |
| `codingagent.research.rag.timeoutMs` | `5000` | Database query timeout in milliseconds. |
| `codingagent.research.rag.ragOnly` | `false` | Restricts bounded research queries to the configured RAG database instead of web search. |
| `codingagent.multiplexerAnswerPresets` | `5 built-in presets` | Suggested answers for paused task questions. Selecting one inserts editable text; it does not submit the response. |

Provider and executable settings use VS Code's machine setting scope. The
provider setup command stores entered provider keys in SecretStorage. Manual
`codingagent.apiKey` and extra gateway headers in `codingagent.headers` remain
plaintext in VS Code settings; do not put them in workspace configuration.
RAG Integrations also stores view-managed keys in SecretStorage and migrates
the legacy `codingagent.research.rag.apiKey` when its provider is activated.
Extra gateway headers are sent with requests and have no SecretStorage path.
The extension does not set an artificial output-token limit; truncated
provider output is rejected before execution. Direct authentication currently
uses a Bearer key and the chat-completions JSON API. Image, WAV/MP3 audio and
PDF references use native multipart input when the selected provider supports
those formats. Provider-specific OAuth, Azure `api-key` authentication, native
provider tool-call execution and incremental provider streaming are not
implemented. Multipart response text is supported; generated provider media is
not previewed or persisted.

The status strip shows the selected provider and model. Use the **Provider** selector to choose the configured default, OpenAI-compatible API, suite relay, or any of the ten browser web providers. The choice is saved per session in VS Code workspace state; changing it while paused affects the next run/resume, and reopening a saved session restores its choice. With no active session, the selector sets the provider for the next new session. Global endpoint, model and credentials are not rewritten by this switch. OpenAI uses the configured OpenAI-compatible endpoint when that is the current default, otherwise the public OpenAI endpoint. The suite relay selects its active server-side model profile and uses the configured relay URL, defaulting to `http://127.0.0.1:8000/api/chat`. Web-provider choices use a visible browser and do not require API keys. Provider switches are disabled while a run is active.

Native sessions, scripts, recovery files, skills/workflows and tool receipts are materialized under `<workspace>/.codingagentlib-rust/`; with shared storage enabled, this directory is synchronized to a separate database partition before the worker starts and after agent tool actions. Active lock and temporary files are excluded. Agent Multiplexer task definitions and results live in `<workspace>/.codingagentlib/multiplexer/board-v1.json`, shared with the project and VS Code users. Board files are written atomically with private directory/file permissions on POSIX. Closing the chat panel leaves a running task active; **Stop** ends it, and deactivating the extension interrupts and closes its worker. A bounded panel trace is retained for display; original events remain in native sessions and ZIPs.

## Implementation and checks

- `src/extension.cjs`: VS Code commands, trust, permissions, SecretStorage, provider setup, comparisons and exports.
- `src/chat-commands.cjs`: slash-command parsing, help text and the `/consortia` mode contract.
- `src/software-factory-artifacts.cjs`: bounded Git bundle descriptors, exact-ref/prerequisite validation, pack size/object accounting, and no-checkout import into per-run refs. These helpers are not yet wired into shared factory stage transitions.
- `src/software-factory-ui.cjs`: board-aware factory choices; shared boards show planning, draft import and read-only validation while run-level execution stays local-board only.
- `src/task-worktrees.cjs`: local factory worktrees and sanitized Git operations, including strict pack indexing with a bounded input stream.
- `src/remote-workspace-store.cjs`: revisioned shared workspace records, SurrealDB schema deployment and record adapter, provider-CAS board and factory-run heads, content-addressed artifacts, and run list/inspect operations. Shared factory execution remains gated until the stage runner uses these APIs and two-install/provider behavior is qualified.
- `src/rag-integrations.cjs`, `src/rag-ingestion.cjs`, `src/rag-content-adapters.cjs` and `src/rag-integrations-view.cjs`: ten-provider profiles, separate SecretStorage credentials, active `rag_search` configuration, safe file/folder staging, Coding Agent chunk proposals, relay worker sessions, multi-profile indexing, provider-native and HTTP-gateway record CRUD, chunk preview and JSONL export.
- `src/model-routes.cjs`: session-scoped model-provider choices and transport routing.
- `src/controller.cjs`: multi-turn model/act/observe driver, saved consortia policy and required multi-role delegation, budgets, follow-ups and cancellation.
- `src/controller-delegation.cjs` and `src/agent-group.cjs`: bounded role delegation, distinct-role group validation, child sessions, concurrency and resource budgets.
- `src/guardrails.cjs`: build-copied JavaScript SDK guardrails used for redaction and destructive-command checks.
- `src/worker.cjs`: request-ID checked native subprocess transport, with out-of-band interruption.
- `media/`: theme-aware webview assets, including the nonce/CSP-protected RAG integrations view; credentials stay in the extension host and imported source text is rendered as text.
- `../rust/src/bin/codingagent-worker.rs`: standalone JSON-lines bridge over the native Rust library. Worker methods `package` and `changes` inspect paused/completed sessions without changing their status.

`npm test` prepares the generated host JavaScript helpers from their canonical
sources before running tests, so a clean checkout does not depend on ignored
generated files. `npm run verify` builds the release worker and runs provider
tests, a mocked VS Code host test with real native execution, file
permissions/step budgets, invalid-plan repair, question/resume, completed-result
ZIP export and interruption of a real command. No paid model calls are made.
`npm run package -- --target linux-x64` creates an installable host-specific
VSIX.

From the repository root, `node scripts/verify-vscode-doc-coverage.cjs` checks
manifest settings, command titles and views against the README/playbook, then
checks that example source/resource paths appear in step-by-step guide sections,
relative README/playbook links resolve inside the VSIX, and every workflow-matrix
row has a numbered playbook section. The repository's
`node scripts/verify-suite.cjs` runs this check as part of its unit gate.

Run the separate actual editor-host check against an installed VS Code executable:

```sh
VSCODE_EXECUTABLE=/absolute/path/to/code npm run test:editor-host
```

On Linux, use the Electron executable (for example `/usr/share/code/code`) and an
available graphical display. The runner uses a disposable profile, extensions
directory and workspace. It verifies activation, registered commands, real editor
selections/diagnostics, attachment commands, the production controller with its
bundled native worker, source-bound verification and ZIP export. It requires a
result written by the actual extension host; a launcher returning zero is
insufficient. It uses deterministic model callbacks and does not automate run
approval dialogs or establish live-provider quality. It also opens the dedicated
Agent Multiplexer view without starting a task. Windows/macOS need their own host
runs. `test/conflict-browser.cjs`, `test/multiplexer-browser.cjs`,
`test/resource-manager-browser.cjs` and `test/workflow-designer-browser.cjs`
exercise production webviews in Chromium.
Set `CHROMIUM_PATH` to the browser executable when it is not at
`/usr/bin/google-chrome`.

The optional Docker Compose worktree integration check uses two disposable Git
worktrees, a locally available digest-pinned image, and real task-local Compose
projects. It verifies distinct app/API ports, database names, project networks,
HTTP responses and cleanup. Run it explicitly with a trusted local image:

```sh
RABBITHOLE_TEST_DOCKER_IMAGE='registry.example/test@sha256:<64-hex-digest>' \
  node --test test/worktree-setup-compose.integration.test.cjs
```

For a focused installed-package check of the visual task editor, build a VSIX and
run `npm run test:installed-flow` with `VSCODE_EXECUTABLE` (Electron),
`VSCODE_CLI` (the editor command-line launcher), and `VSCODE_VSIX` set. It uses
a disposable profile and workspace, selects one Flow node, applies and reads
back agent/model, skill and tool configuration, and verifies that the task stays
a draft without making a model request. The cross-platform quality-gates matrix
is configured to download stable VS Code for each runner, install that runner's
exact packaged VSIX, and run this check on Linux (under Xvfb), Windows and both
macOS architectures. The test runner handles Windows `code.cmd` launchers
explicitly.

Text references can select a one-based page with `@file:src/large.txt#page=2`.
Invalid or unavailable pages produce an attachment error and never substitute the
first or last page. Combined text previews have a 48,000-character budget, preserve
Unicode pairs and label omitted content; native file tools can inspect later
pages. Media references retain their separate transport budget.

The extension uses the [native Rust tool set and limits](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/rust/README.md#native-capabilities). Advanced Python/browser features are not silently substituted or advertised. The suite's browser applications and Python server remain independent of this extension.

## Telegram phone connection

Run **RabbitHole: Connect Telegram**, enter a bot token from [@BotFather](https://t.me/BotFather), then send the one-time `/pair 123456` code shown by VS Code to the bot in a private chat. The code expires after ten minutes. The extension stores the bot token in VS Code SecretStorage and binds one private Telegram chat; `/disconnect` in Telegram removes the pairing, and **RabbitHole: Disconnect Telegram** removes the saved token too. The extension uses Telegram Bot API long polling, so the bot must not have a webhook configured. The update offset is retained to avoid replaying processed messages after restart. Phone messages and bounded progress/completion notices pass through Telegram's servers.

Phone commands are `/status`, `/sessions`, `/run <goal>`, `/resume [follow-up]`, `/pause`, `/stop`, `/tasks`, and `/task <id> status|pause|stop`. `/run` uses the open workspace, selected model route and current VS Code permissions. `/resume` continues the currently selected session. File/command permissions remain those configured in RabbitHole; any existing host action-review prompt still appears in VS Code and can wait for desktop input. Multiplexer commands inspect or stop/pause tasks already in the loaded project board; they do not create or approve new queue tasks. Telegram cannot approve desktop dialogs or operate CLI task terminals. Do not add the bot to a group. Configuration archives can include the bot credential and paired chat ID; archive files contain plaintext credentials, so protect them accordingly.

## Agent Multiplexer view

Paused, failed and interrupted built-in tasks with saved sessions expose a **Resolution dialog** action on their task cards. It opens a temporary multi-turn chat using the task's configured model and bounded saved-session context. The dialog has no tools and does not change board state; **Resume task with this reply** sends its latest model response as a recovery follow-up while honoring the task's configured run-approval setting. Dialog messages are not saved to the task or agent session. Web-only providers do not support this dialog.

Failed built-in tasks, plus paused or interrupted built-in tasks with saved sessions, also expose **Auto resolve** in Kanban. It starts a persistent Resolution Board with up to four enabled multi-agent roles. Each role returns a bounded, independent diagnostic report with edit, command and shared file tools disabled; the task agent cannot act until every assigned role succeeds. The task agent then attempts recovery under the task's existing permissions, run approval, tool approvals and attempt limit. Board status and redacted role summaries remain on the task card for review. Reports are diagnostic evidence, not verification, and the task's saved result and workspace changes still require review.

Each built-in task can enable or disable automatic scheduling after a provider returns a validated rate-limit reset time. The default keeps the current behavior: the saved session is scheduled no earlier than the reset, and ordinary VS Code run approval is still required. Turn the option off to leave the task failed for manual review. External CLI tasks do not use this policy.

Open the **Agent Multiplexer** Activity Bar view or run **RabbitHole: Open Agent Multiplexer**. After Quick task saves a draft, the new task is brought into view and focused on the current Kanban board or Flow canvas; Kanban filters are cleared and a collapsed lane is expanded if needed. See the [Multiplexer UX roadmap](https://github.com/BDUG/rabbithole/blob/main/specs/AGENT-MULTIPLEXER-UX-ROADMAP.md) for product direction and qualification gaps. The top-level **Board**, **Fleet**, **Attention**, and **Evals** tabs expose project tasks, cross-project activity, and workspace-authored evaluation suites. Fleet shows task activity from every open project board; Attention lists every task that awaits a user answer, review, or decision, including Fleet items marked deferred. The project Board presents the same task records in Kanban, Queue, or Flow. The default **Kanban** view is a local task board and needs no external tracker or account; it uses the full webview width and groups saved tasks into Backlog, Ready, In progress, Review, Done and Needs attention lanes, or into agent ownership lanes for workload review. In status grouping, Needs attention takes precedence for unanswered agent questions, pending inbox decisions, and failed, cancelled or interrupted work; cards still show their lifecycle status. Result approvals stay in Review, while overdue tasks stay in their lifecycle lane and match the attention filter. Lane widths can be adjusted by dragging or keyboard-resizing their dividers; widths persist per workspace, and double-click restores the responsive default. All lane cards participate in page scrolling rather than being hidden in independently capped lane scroll areas; current filters show a matching/total count and a Clear filters control. The board heading and accessible name identify the active grouping, and Kanban filters are hidden while Flow is open. Search matches task name, goal, last message and agent; quick filters surface work that needs you, active work, review, ready tasks or completed tasks; a separate priority filter narrows the board to Urgent, High, Normal or Low work; due-date filters cover overdue, today, next 7 days and tasks without a date; overdue active tasks also appear under Needs you. Agent and label filters are built from workspace agent assignments and labels used on active tasks; click an agent avatar on a card to filter to that owner; save them in named views to return to a specific agent’s queue. In By agent grouping, lanes appear only for owners with saved tasks and summarize running, queued or scheduled, and attention work; paused tasks with unanswered agent questions are counted as needing attention. The collapsed Agent team roster lists configured workspace agents and saved-task owners with stable avatars, descriptions and running/queued/attention/completed counts; running agents also show up to two active task titles, and selecting an entry filters the board. Counts describe saved work, not capacity, and no reporting hierarchy is inferred. When provider reports exist, roster cards also summarize model calls, reported tokens and tracked time across that agent’s saved tasks; missing values stay unavailable, with no cost or capacity estimate. Less-used filters and saved-view management sit in the collapsible More filters & views panel, which shows the active-filter count. Save up to 12 named views per webview, including search and all filters, including due date; saved views appear as one-click chips above the board, and the saved-view picker shows each view’s current matching-task count and explains when no views have been saved. Selecting a view fills its name for editing; the action label distinguishes saving a new view from updating an existing one. Import or export views as JSON to share definitions without task data. Clear filters resets them, and Escape clears the search field. Stable colored agent initials identify task ownership, including separate configured external CLI executables; run-history entries repeat the attempt owner’s avatar and resolved name so older work remains attributable; an owner saved from a missing workspace agent stays visible as Unavailable in task editing, Flow, Kanban, Fleet, run history and the roster until you explicitly choose an available agent or the workspace default; handoff cards reuse the sender task identity, while review work also shows the human reviewer. Tasks carry Urgent, High, Normal or Low priority; Kanban sorts priority within each lifecycle lane and Flow shows it with each task. The task editor also supports up to 8 labels per task; labels appear as card chips, are searchable, and travel with templates, Flow JSON and muxiX board interchange. Tasks can also carry a delivery due date, shown as due today or overdue and sorted by date within each priority level; it is separate from the existing Run at schedule and travels with templates, Flow JSON and muxiX boards. Search and filter choices persist across webview reloads. Collapse any lane to a slim header and count, with each lane’s collapsed state remembered across webview reloads. Completed cards still identify whether the worktree is ready to integrate, already merged or closed. Drag task titles across status lanes to move eligible tasks: Backlog and Ready moves change draft/queued state, retry drops queue eligible failed tasks, and Done uses the existing result-approval or manual-completion flow. The **Move to Backlog** and **Cancel task** card actions provide keyboard-accessible state changes; a drop never starts or interrupts an agent. Running work still needs its run controls, and review or completion still follows the matching approval or completion action. For paused, failed or interrupted built-in tasks with a saved session, **Just define done** lets the user enter a completion note and mark the task done manually; dependent tasks may then become eligible. Status pills use plain-language labels such as Waiting on you, Ready for review and Run complete, with distinct theme-aware cues; completion remains separate from integration. Cards expose safe next steps directly: queue a draft, run queued work, answer a pending agent question, resume a saved built-in session, retry interrupted work, or approve a saved result. Kanban cards show the pending question or review summary inline, with Answer, Approve result and (for saved built-in sessions) Request changes actions. Long task outcomes use a three-line preview with an accessible Show full outcome control to avoid nested scrolling in the board. The collapsed More details disclosure also includes the latest bounded attempt summary and status, including after a task leaves review. Run history shows saved session references and elapsed time per attempt; **Open session** opens that attempt’s saved conversation for inspection without running or resuming work. A timeline entry also links to the retained verification receipt when it is attributed to that attempt. Pending and uncertain agent handoffs show the sender agent avatar, sender task and message excerpt; Needs you includes them, and Review handoff opens the task inbox without accepting or running the message. An empty board offers a Quick task entry; an empty filtered view explains the mismatch and offers a one-click reset. Use **Flow** to switch to the dependency graph. Shift-click or Shift+Enter selects multiple task nodes; **Queue selected drafts** adds the selected drafts atomically to the queue without starting agents. Start the queue when ready. Permission settings use one target at a time: Global defaults, Workspace overrides, the Selected task, or New task defaults. The three controls set edit access, commands and tools, and Start run auto-approval. Workspace and New task values can inherit per field; a selected task can inherit its run approval from the workspace. New task defaults are copied into new drafts. Tool, browser and command approvals remain active. The selected view is restored after the VS Code webview reloads; this is a webview UI preference separate from the workspace task board. The Fleet view across open projects separates Needs you (questions, pending agent handoffs, failures, interruptions and result approvals) from Review, Running and Ready (drafts, queued and scheduled work), puts unanswered questions first, shows the primary next action plus any other attention reasons on the same task, summarizes task/action/review/running counts, and searches task titles, outcomes, projects, owners, roles, labels, external tracker keys, attention text and recent collaboration messages. Fleet search and agent selection persist across webview reloads; F focuses Fleet search, Escape clears the query, Clear Fleet filters resets the status, agent and search together, and status-filter counts remain independent of search and agent selection. Save up to 12 named Fleet views that capture the current status filter, project-scoped agent and search; one-click chips show live matching counts, and the saved-view disclosure lets you update, delete, import or export JSON definitions. Fleet view files contain no task data or filesystem paths, and secret-like text is redacted on export; imported agent filters map by project and display name, and ambiguous or unavailable identities are skipped with a status message. Fleet also lets you defer an attention item for one hour in this webview; Deferred keeps it accessible, All still shows it, and it returns to Needs you when the hour expires. Deferral is a local view preference and does not change task state. and shows a concise next step for attention items; queue-disabled actions name the running task when available. Reported per-task model calls, tokens and elapsed time appear only when the saved provider usage data is available; missing token counts remain explicitly unreported. Fleet filter and project-scoped agent choices persist across webview reloads; opening a Fleet task leaves a highlighted return target and **Back to opened task** action so you can jump back to that card. Choose **Quick task** from the header or task editor to create a fresh draft in one screen: enter a short title and outcome, with an optional workspace-agent assignment. Existing tasks open through their own Edit action. The compact composer saves only those basics; its owner selector shows the selected workspace agent avatar and configured description, and it also lets you create an editable draft from a saved global task template. Use the full task editor for model, tools, skills, access, CLI settings and prerequisites. The final action saves a draft only; it never queues or runs a task. **[d] Design a team** opens a planning wizard and sends the goal plus bounded repository facts through three sequential Planning-model rounds: initial task decomposition, a completeness/risk/ownership/dependency audit, then plan refinement. The final review shows the audit and a 2–8 task dependency plan with editable titles, goals, agent assignments, prerequisites and optional human-review gates per task; unnecessary tasks can be removed before saving, while at least two tasks remain. Saving validates the proposal and adds only local draft tasks; no agents start, no worktrees are prepared and no permissions are granted until the user separately queues and approves runs. The planning request excludes source-file contents. The view keeps its bounded task board in `<workspace>/.codingagentlib/multiplexer/board-v1.json`. Its dependency graph connects prerequisite ports by pointer or keyboard, removes selected edges, supports persisted node placement, shift-click/Shift+Enter and marquee multi-selection, group dragging, alignment, horizontal distribution, automatic DAG layout reset, selected-subgraph duplication as fresh drafts, one-prompt built-in or CLI fan-out into 2–8 queued copies that preserve task configuration and use distinct worktrees (no agent starts until the separate queue run and per-task approvals), zoom, canvas panning and a navigable node/edge minimap, and opens each node’s full configuration editor. Drag updates only moved nodes and their incident connectors/minimap edges, keeping per-frame graph work proportional to the moved nodes’ degree at the 100-task board limit. Dependent task cards show whether prerequisites are waiting, blocked with a failure reason, or completed without a result summary. Nodes without saved positions use automatic DAG layering. Tasks capture a goal, optional external tracker link, selected built-in persona, configured model route, workspace skills, edit/command permission, optional configured parallel-role delegation and timeout. A per-task result review gate saves successful output in a review state and pauses the flow until the user approves it; dependent nodes receive no result context before that approval. Native flow JSON preserves the gate. Built-in tasks with a saved session also offer **Request changes**: bounded feedback resumes that same session through the ordinary run/resume approval, then the user reviews its replacement result. CLI review remains approval-only because an external process has no resumable Coding Agent session. Built-in tasks can discover the native tool catalog and select per-task tools. The task editor and Flow canvas distinguish unrestricted access from a restricted allowlist: unchecked means all host-available tools, while a checked empty list disables all native and browser tools. The canvas can apply that choice to one node or a selected group; configured delegation roles remain separately governed. A saved tool allowlist remains visible and is preserved when a reopened editor has not rediscovered the live catalog; those saved entries stay locked until discovery refreshes the available choices. Native tools remain constrained by existing permissions; explicitly selected browser tools run in an isolated task context and require modal host approval for every navigation, snapshot, click, fill, screenshot, flow recording, flow management, or replay step. Browser flows save at most 30 navigate/click/type steps and 100 workspace flows; typed values are omitted and requested again for each replayed type step, while navigation URLs with query or fragment data are rejected during recording. Flow JSON is stored privately under workspace-scoped extension storage, separate from temporary screenshots. ConfigManager archives now include validated flow records mapped to destination workspace names/order; local paths, browser profiles, cookies and storage state are excluded. Browser results are bounded and recorded as native session receipts; screenshot files stay in workspace-scoped editor storage and reach only image-capable model routes. Parallel child roles do not inherit browser controls. Agent and skill catalogs are cached per workspace for up to 15 seconds during Fleet and progress updates; **Refresh** forces an immediate rescan, and task launch still resolves the current workspace agents and skills. Discovery reads the native tool catalog through the shared workspace worker, starting it only when needed, then adds the browser tool definitions. Reusing the worker avoids contending for the workspace session-store lock, and discovery sends no model request. Creating or inspecting a task makes no model request. **Run queue** executes built-in tasks sequentially by default through RabbitHole's native controller; each task still presents the normal VS Code run/resume approval. The opt-in **Parallel built-in** mode batches independent ready tasks only when every task has a distinct prepared worktree; each receives an independent worker/session and its own run approval. Built-in and CLI batch modes share the **Max concurrent** setting of two, four or eight tasks. This mode remains experimental outside the Linux deterministic concurrency paths qualified in the status report. **Stop queue** cancels the active built-in task or CLI batch, then leaves every not-yet-started task queued; direct per-task Stop remains scoped to the selected task. For external CLI tasks, explicitly enable **Parallel CLI**; it uses the same **Max concurrent** setting as Parallel built-in. The queue batches independent ready CLI tasks up to that limit at every graph stage after their prerequisites complete. Each batch requires distinct, clean, prepared Git worktrees and per-task approval; any decline starts none. In detached CLI mode, stdout/stderr is captured as a redacted UTF-8 tail of at most 4 KB and saved as the task result for dependent nodes; it may contain project data and is included in portable task-board archives. While the webview is open, detached-mode task cards also show their own redacted CLI stream with a bounded 12,000-character tail. Stream bursts update each affected pane at most once per animation frame, while the in-memory tail captures every received chunk within its bound. The detached-mode byte-bounded output tail is saved with each task in the workspace board and is included in portable editor configuration archives; it may contain project data. Pause and Stop target the active task ID. Built-in runs carry a task-scoped AbortSignal to their runner; Stop interrupts the associated native run, checks cancellation before and after the run-approval boundary, and records an explicit cancellation as cancelled even if the controller reports paused. A completed Multiplexer task does not trigger Chat’s automatic Parallel Reviewer; that reviewer remains scoped to idle Chat runs and cannot be manually started during a Multiplexer task. CLI Stop cancels only the selected process; a CLI batch failure cancels siblings and later queue work. The task file browser searches task worktrees or the selected workspace for literal, case-insensitive text. It reads regular UTF-8 files only, skips binary and oversized files, caps each file at 256 KiB, total reads at 8 MiB and matches at 1,000, and labels incomplete scans. File lists and search matches display in 100-item pages; the UI identifies the 1,000-match cap so you can narrow a query. Search does not execute file contents or follow symlinks. A worktree is not an OS sandbox, and the CLI runs as the current OS user with network access. A failure stops the queue. One-time schedules (at least one minute and at most one year ahead) persist across extension reloads and re-arm on activation; when a schedule fires, execution still presents the normal VS Code run/resume approval. If an API model returns HTTP 429 with a validated `Retry-After`, a built-in task with a saved session is scheduled no earlier than that delay and continues the saved session after the same approval; missing reset metadata and external CLI failures stay manual. Failed scheduled work is not replayed, and other tasks due at the same time become queued for review. Pause/stop controls apply to the active controller. Interrupted built-in sessions with saved IDs can be explicitly resumed without replaying the original goal. Interrupted detached CLI tasks require worktree inspection before a fresh retry can be queued; the review summarizes uncommitted paths and commits ahead of the task base, and the later CLI process still needs its separate launch approval. Approved CLI processes run under a detached local supervisor, so closing or reloading the extension leaves them running; the board reattaches to their status and bounded output on reopen. If the supervisor or machine stops, the task is marked interrupted for inspection. **Restart once after interruption** is an opt-in task setting for detached CLI tasks: the journal records the CLI child PID, and activation only starts a fresh invocation after confirming both the supervisor and child process have exited; it then checks workspace trust, prerequisite status, the same prepared Git branch, and clean Git state twice before repeating the saved goal. Dirty/missing worktrees, a changed branch, active queue work or untrusted workspaces stay interrupted and require manual review; the attempt is consumed so activation cannot loop. This does not resume a provider-owned CLI conversation, and the process still runs as the current OS user with network access. Interactive-terminal and portable flow imports do not retain this host-specific policy. CLI tasks also offer an **Interactive VS Code terminal** mode: after the same ready-worktree and per-run approval gates, the configured executable runs as the integrated terminal process with its literal argument vector, the prepared worktree cwd, and a strict minimal environment. The terminal shows live interactive output; that output is not captured, redacted, or persisted in the task board. The task card retains a bounded receipt with executable basename, exit status, timeout/cancellation state, and an explicit note that terminal output was not captured; it does not show task worktree paths. The task status can be reconciled from a still-open terminal after extension reload; if the terminal is gone, the task becomes interrupted for review and an explicit fresh retry. Terminal persistence depends on VS Code host behavior and settings; reboot or cross-machine recovery is not promised. **Show terminal** focuses a matching active terminal. An optional task source can be configured per workspace under **More tools**. The Rust tracker MCP supports Jira, Linear, Shortcut, Azure DevOps, GitHub Issues, GitHub Projects, GitLab, YouTrack, Plane, OpenProject, Redmine and Taiga. Explicit sync imports new records as drafts; linked task title and goal refreshes preserve local edits and report conflicts. Publishing creates or updates only the selected task title and goal after a native confirmation. Tokens are requested for each action and are not saved. GitHub Projects asks for `owner/repository` during publish when none is saved in the workspace source; that one-action value is not saved. Source status remains metadata; task lifecycle, permissions, comments and sprint state are not synchronized. Build the MCP binary as described in the [tracker MCP guide](https://github.com/BDUG/rabbithole/blob/main/mcp-server/README.md).

The task editor keeps the common task fields in view. Skills and context plus Permissions and orchestration are collapsed by default and reopen automatically when the selected task already uses those settings. Optional typed input/output schemas and the external tracker link are grouped under **Advanced task settings**; the section starts collapsed for ordinary tasks and opens automatically when the selected task already uses those options. Prepared worktree setup/teardown options use a separate disclosure that opens for configured tasks. External CLI arguments and process mode appear only when that executor is selected; switching to it opens the configuration panel.

When the task board is empty, choose **Quick task** for one draft or **Plan a team** to ask the configured Planning model for a small, editable task breakdown. The review summarizes which tasks can start independently, shows dependency stages as a compact stage strip, labels each task’s stage, and shows ownership and human review gate counts as compact chips that update when you edit the plan. Before saving, missing task titles or agent instructions are identified on the card and focused for correction. Actual parallel runs still depend on queue settings and ready worktrees. Each proposed task explains why it is a separate deliverable and shows its prerequisites. Kanban cards also link to prerequisite tasks and tasks they unlock. Agent assignments show the selected agent’s avatar and configured description to help check role fit. Reviewing or saving the plan adds drafts only; it never starts agents. Quick task suggests an editable title from the first sentence of the outcome so you can focus on describing the result. The Run task button shows Ctrl+Enter or ⌘+Enter by platform; the shortcut follows the normal run-approval flow and is ignored while focus is in a text-editing control.


Built-in tasks can send a bounded, redacted handoff to a queued, paused or failed task in an open project. The recipient can accept it for a later run or choose **Accept and run task**. That action requires an eligible recipient, starts only after the user click, and still passes the normal built-in run approval or CLI worktree and launch confirmations. Handoff text is untrusted context and cannot grant tools or permissions.

The **Fleet** at the top scans up to 100 saved tasks in each of the first 50 open projects, ranks attention globally, and displays the highest-ranked 500 tasks. Needs you includes unanswered questions, pending handoffs, result reviews, failures, interruptions, cancelled tasks and overdue unfinished work; Review lists only tasks waiting for result approval, Running shows active work, and Ready filters drafts, queued tasks and scheduled tasks. Overdue and Due soon filter incomplete tasks by their local calendar due dates. Completed and cancelled tasks remain available under All. The summary shows action/review/running counts, and unanswered questions sort first. The Agent filter narrows the visible Fleet rows to one owner in one project and shows counts for the currently displayed tasks; it does not merge same-named agents from different workspaces or claim capacity. Rows open the task in its owning workspace. When a built-in task is paused for an agent question, Fleet shows the redacted question and offers **Answer question**; the saved session resumes only after your answer and the normal run approval. Review and failure rows open the owning task for its existing review or recovery actions. Cards show agent identity and reported per-task usage where available. Fleet reports project boards it cannot read and any view-limit omissions.

Each task may also define a prepared-worktree setup executable, literal JSON argument vector and timeout. Setup is inert until **Run setup** is explicitly selected; the host shows the exact executable, arguments, worktree branch, timeout, supplied task metadata and execution boundary before confirmation. The setup process receives `RABBITHOLE_WORKSPACE_ROOT`, `RABBITHOLE_WORKTREE_PATH`, `RABBITHOLE_TASK_ID`, `RABBITHOLE_TASK_BRANCH`, `RABBITHOLE_BASE_BRANCH`, and `RABBITHOLE_BASE_COMMIT`, and a stable `RABBITHOLE_TASK_NAMESPACE` (`rh_` plus 20 hex characters derived from the canonical workspace path and task ID), in addition to the minimal OS environment. Use that namespace for project-specific database, cache, container, or service names. The shipped setup example writes distinct `APP_PORT` and `API_PORT` choices from an ignored base-workspace registry, serialized across concurrent setup runs and checked against loopback listeners when allocated. The host does not hold a socket reservation after setup or create databases; projects must consume the environment file, handle bind failures, and isolate shared external services or serialize work. For a managed Compose start, the task card provides an explicit stop action and prevents setup changes until services are stopped. Setup runs as the current OS user, has network access and is not an OS sandbox. Captured output is capped at 512 KiB; the task board retains a secret-redacted 4 KiB UTF-8 tail in its setup receipt and displays it on reload. Redaction masks configured secret values, but other project data may remain in the tail. Task boards are included in portable VS Code configuration archives, so treat those archives as containing project output. A successful receipt tied to the setup configuration is required before direct or queued agent launch; editing setup invalidates the receipt. Failures, timeouts and cancellation leave the task blocked and the worktree available for inspection. Flow export carries only the inert setup definition; imported flows create drafts and never execute it. An optional **Prepared worktree teardown** uses a separate absolute executable, literal argument vector and timeout; teardown can only be started from its explicitly reviewed action, receives the same bounded task metadata, runs without a shell, and records a separate secret-redacted receipt. A successful current receipt is required before closing, archiving or deleting a ready worktree. Failed teardown keeps the worktree open for inspection and retry. After successful teardown, setup must run again before the agent can continue; setup clears the prior teardown receipt, so the final teardown still must be run before cleanup. The task card offers **Open worktree folder** after a fresh Git worktree inspection. The view can browse up to 1,000 tracked or non-ignored regular files from the task worktree, or from the base workspace when no worktree is prepared, and open them in the VS Code editor. Both scopes use bounded literal search and reject symlinks and oversized files. Worktree preparation offers **Prepare from HEAD** and **Fetch origin default**. The origin action first asks for confirmation, resolves `origin`'s published default branch, fetches that branch noninteractively, and creates the task branch from the resulting exact commit. It updates only the `origin/<default>` tracking ref; it does not switch or edit the base checkout. If the base workspace is dirty, a second confirmation explains that local edits are excluded. The selected source, branch and commit are saved with the task. Either source can then be inspected, diffed, merged when the base commit is still unchanged, or closed when clean without force removal. File listing checks candidates with bounded parallelism and scans no more than 5,000 Git paths per request; the UI reports when either limit truncates the listing. File browsing rejects traversal, symlinks that escape the worktree and files above 2 MiB. **Hunks** lists bounded text hunks from every ready task worktree; select hunks across tasks and apply them together to a clean base workspace. The selection is re-read and validated against current task diffs, and Git checks the complete patch before applying it to the index and working tree. This creates no commit and does not merge or close task branches. It rejects stale selections, unsupported file operations, oversized patches and dirty base workspaces. Built-in Coding Agent sessions run from that worktree path and remain stored there; the task records the root for later session inspection and resume. Preparation defaults to a clean base workspace; when the base is dirty, a separate confirmation is required and uncommitted changes are excluded. Both the local HEAD and fetched origin-default sources are supported. For GitHub-compatible remotes, **Fetch PR head** asks for a pull request number and, after a separate modal confirmation, fetches `refs/pull/<number>/head` from `origin` into an isolated task worktree. The exact commit and PR number are saved; the base checkout remains on its current branch. This requires the remote to publish pull-request refs and does not provide an OS sandbox.

### Task worktree environment setup example

The extension ships [`examples/worktree-setup-template.cjs`](examples/worktree-setup-template.cjs) as a starting point for a project-owned setup command. Copy it into your project, add `.rabbithole/` to the base workspace `.gitignore`, then configure an absolute Node executable and the copied script path in the task’s **Prepared worktree setup** fields. The extension runs it only after **Run setup** and the explicit confirmation dialog. The template checks that it is running in the selected worktree, validates the host-provided task namespace, refuses symlinked paths and user-managed output, and atomically writes a mode-0600 `.rabbithole/task.env` file. It derives stable `DATABASE_NAME`, `COMPOSE_PROJECT_NAME`, and cache namespace values, plus distinct `APP_PORT` and `API_PORT` choices from a private registry under the VS Code profile's global storage. The registry is shared across repositories opened in that profile, serialized across concurrent setup runs, checks IPv4/IPv6 loopback availability before a task first claims a port, and prunes entries for removed worktrees. This machine-local runtime registry is excluded from portable configuration archives; only task-local `.rabbithole/` output needs the project's Git ignore rule. A checked port is not an OS reservation: another process can bind it later, so services must still handle bind failures. Existing task claims stay stable across setup reruns, including while that task's service is listening. After this allocator contract update, tasks with a successful setup receipt from an older runtime must run the reviewed setup again before launch; stop managed Compose services first.

For a Compose project, define service port mappings and database initialization from those variables. To start services as the explicitly approved setup action, configure the template arguments as `["/absolute/path/to/copied/worktree-setup-template.cjs", "--compose-up"]`. It runs `docker compose --env-file .rabbithole/task.env --project-name "$COMPOSE_PROJECT_NAME" up -d`. For example, map `${APP_PORT}` to the web container port and `${API_PORT}` to the API container port, and use `${DATABASE_NAME}` for the database name. To stop only that task's Compose project later, run the copied script with `--compose-down` from that task worktree; the command does not remove volumes and clears its active-service marker only after Compose exits successfully. The task card offers **Stop services** for configured Compose tasks, after showing the exact executable, arguments, project name and execution boundary for confirmation. The board blocks worktree close, archive, deletion, and setup-command changes while that marker exists. This gives each Compose project its own project/network/resource names when the Compose file uses them; it does not create database credentials or migrate a shared external database. The extension does not stop services automatically when a task completes; stop them with `--compose-down` before closing, archiving, or deleting the task. The marker is task-local state, not a live Docker health check, so inspect Docker if a manual cleanup or external change may have made it stale. Projects must handle port-bind failure. Setup still runs as the current OS user with network access and is not a sandbox. See the [Compose CLI options](https://docs.docker.com/reference/cli/docker/compose/) for `--env-file` and `--project-name` behavior.

Typed graph contracts are checked when a task is edited, queued, scheduled or launched. Each input-schema property must be a selected prerequisite ID; required inputs need a producer output schema, and the producer's types and guaranteed required fields must satisfy the consumer schema. Legacy boards remain loadable for review, while invalid dataflow is blocked before execution. Single-node and group canvas moves share one serialized save transaction; failed saves roll back, refresh the authoritative board, and are drained on extension shutdown.

Task progress replaces only the changed task card and direct dependent cards whose readiness labels may change, then updates the matching graph node in place. Unrelated cards, the existing SVG canvas and prerequisite edges stay mounted during live runs; graph reconstruction is reserved for structural or layout changes. The Chromium fixture checks identity preservation on a 100-node graph with 2,672 edges and verifies dependent readiness updates.

Tasks can also use a configured external CLI. Configure an absolute executable path and a JSON argument vector containing `{{goal}}` (and optionally `{{workspace}}`). For detached CLI agents that support MCP over stdio, include `{{mcp-config}}` in the provider-specific argument position where its MCP configuration file path belongs (for example, Claude Code accepts `--mcp-config {{mcp-config}}`). This opt-in creates a private per-task MCP config with read-only `task_status` and `terminal_read` tools. They expose only this task’s status/receipt and bounded, already-redacted output. The config file is mode 0600 on POSIX and removed when the CLI exits. Interactive terminal mode does not support this token. Arguments are passed literally with `shell: false`; only a minimal standard runtime environment is inherited. Do not put credentials or sensitive values in arguments: the task board is included in portable editor configuration archives. Use the CLI credential store. A CLI task must have a ready dedicated Git worktree and normal launches prompt for permission; the saved `autoRestartOnHostRestart` opt-in authorizes one safe detached retry after a host interruption without a second prompt. The warning explains that the program runs as the current OS user with network access; a worktree is not a security sandbox. Runtime and combined stdout/stderr are bounded, output is secret-redacted before it reaches the view and saved task result, Stop sends a process-group termination on POSIX, and a bounded execution receipt is stored on the task. After explicit approval, a detached local Node supervisor owns the CLI process and a private control socket; extension shutdown does not stop that worker. The extension reconnects to its bounded, redacted runtime journal on reopen. Recovery compares recorded process-start identities to avoid confusing a reused PID with the old process; missing identity is treated as unknown and blocks automatic restart. A supervisor crash or machine reboot can still interrupt the process and requires worktree review before retry. CLI sessions cannot be resumed through the built-in Coding Agent session store. Visual flow export never transfers CLI paths or arguments.

This remains a local task manager: external CLI agents use their own provider credentials and session systems. The detached worker is process continuity on the same live machine, not reboot recovery or an OS security sandbox. Concurrent built-in task sandboxes and paging tasks without dedicated worktrees remain open. Parallel CLI mode uses Git worktree isolation, not an OS security sandbox. Skills are loaded from the selected project at launch for built-in tasks, not pinned by content hash. Parallel delegation is the existing controller's configured role mechanism, not multiple independently isolated agents. Merge conflicts stay in the worktree for manual resolution. Review project diffs before accepting changes.

Each built-in task also retains bounded model-attempt telemetry across session resumes: attempt/failure/retry counts, reported token totals and elapsed request time. These are provider-reported usage figures, not a billing ledger; absent or overflowed token fields remain explicitly unavailable. CLI usage is not reported by this contract.

Each serialized built-in task run gets a forked Controller session, pause and abort state. After it finishes, RabbitHole restores the Chat Controller and panel state; the task session remains on its task record and does not replace the workspace's default Chat session. The worker and host callbacks are still shared, so this does not enable concurrent built-in task runs.

The Agent Multiplexer runs as part of this VS Code extension. Its project-local
board is the durable source of task definitions and bounded results. **Import
flow JSON** creates read-only task drafts with fresh IDs; **Export flow JSON**
contains task design only. Attempt history, results, verification reports,
human review decisions, inbox messages, sessions, worktrees, merge commits and
other runtime state remain on the local board. The bundle records this limitation
in its description. Flow JSON also supports optional visual-flow transfer. Native
task state does not require an export/import round trip.

The **Evals** tab stores reusable workspace suites separately from the task
board. Each suite case becomes a normal built-in task in its own Git worktree,
all based on the same recorded commit. Evals uses the existing run approval,
workspace trust, task permissions and command allowlists. Passing requires a
completed task and current native passing receipts for every declared check on
that attempt; task summaries and model claims do not affect the score. The view
keeps per-case reports and links to the generated tasks. Suite export includes
only suite definitions, and no worktree is merged automatically. This feature
is separate from the fixed real-model CLI harness under `evaluations/coding-agent`.

In **Flow**, select one or several nodes to edit task name and goal, agent and
model, Build/Plan mode, permissions, timeout, verification commands, typed data
schemas, result review, workspace skill pins, or built-in tool allowlist. Apply
configuration sends only changed fields; clearing an existing JSON field clears
that setting. Plan mode disables edits and commands. Prompt-relevant shared skills
from the default browser-agent profile load automatically for built-in tasks; workspace pins add reference
context and never grant permissions. The panel adapts to narrow editor widths. An
unchecked tool restriction means all host-available tools; a checked empty list
disables them.

The task editor also supports **Reusable global task templates** through
`codingagent.multiplexerTaskTemplates`. Save a built-in task configuration to
reuse its prompt, model/provider, persona, workspace skill/tool names,
permissions, orchestration policy and verification definitions across projects.
From **Config**, select a saved template and choose **Edit template
details** to open the full task settings editor. Saving updates the selected
global template; it does not change existing project tasks or start a run.
Using a template creates a new inert draft; it does not launch a model or
process. Workspace prerequisites, worktree setup and location, task IDs,
sessions, results and runtime state are excluded. Review skill and tool names
against each selected workspace before running; the normal trust, tool and run
approval gates still apply. The setting is bounded to 50 templates and included
in the existing machine-settings archive exchange.

## Global skills, agents, workflows and tools

Agent Resources includes a graphical ontology editor with mind-map and list
modes. It maps stable concept IDs to preferred terms, aliases and definitions,
with optional parent concepts. The global library and portable resource profile
store this ontology. `resources ontology` reads or maps terms,
`resources ontology-save` validates updates, and `resources mcp` serves the
`agent_ontology` MCP tool and `rabbithole://agent-resources/ontology` resource
over stdio.

Open the **Agent Resources** Activity Bar view or run **RabbitHole: Open Agent Resources**. Its **Resources** and **Workflow Designer** tabs switch between the resource manager and visual workflow editor. Resources opens on **All**, where one search covers skills, agent personas, workflows and available tools; category tabs show live counts and narrow the list. Quick actions can create resources, open the visual designer or start MCP connection setup. Skills, Agents, Workflows and Tools remain separate from RabbitHole chat. The global library is stored in VS Code's extension-global `resources.json` file and applies across workspaces on that extension host; **Open global file** reveals its location and contents. Saves use bounded JSON entries, atomic file replacement and per-entry SHA-256 checks to reject stale edits. This file is separate from workspace settings and the optional shared database; it contains no provider credentials.

**Save resource profile…** exports the global skills, agent personas, workflows and ontology as a portable `rabbithole-resource-profile/v1` JSON bundle. To use its workflows in Configurator recipes, save the bundle under the repository's `profiles/resources/` directory, refresh Configurator's profile library, and select the workflow ID in the recipe editor. **Load resource profile…** validates the bundle and asks before importing. New resource IDs are added and existing same-ID entries are kept; if the bundle includes an ontology, it replaces the current global ontology. Dynamic tools, MCP connections and credentials are excluded. The profile types are separate: resource profiles package reusable resource contents; Agent Profiles define harness guidance and preferences while referring to resource IDs; ConfigManager runtime profiles describe host services/programs and start only through an explicit user action. The Agent Profile's optional settings snapshot is not a runtime profile.

Create or import a skill, add or edit an agent persona, and enable or disable global skills, personas, workflow definitions and native tools from the same view. New skills can be saved as workspace `SKILL.md` files or in the global library. Global resource switches apply across workspaces; project and session resources retain session-level switches. Native-tool toggles filter tools from future model requests. They cannot grant filesystem, command, network or edit permissions, and this view cannot add native tools. Project skills can be edited in place or copied to the global library; project agent and workflow sources can also be copied globally without changing their source files. Imported files are text or JSON and are never executed; relevant skills or selected persona instructions may be sent as model context, so review them before saving. Skill, agent and workflow content is limited to 64 KiB per entry.

**Sources** is seeded from the supplied skill repository, agent persona and workflow source lists, plus the official MCP Registry API. Add GitHub repositories or direct resource-file URLs for skills, agents and workflows; MCP sources can use public HTTPS APIs. Repository discovery reads matching files from the repository tree: `SKILL.md` for skills, prompt/persona Markdown or text files for agents, and Markdown, text, JSON or YAML files in workflow/flow/template locations for workflows. It does not import repository homepages, README previews or unrelated web pages as resources. Fetch one candidate at a time into a review draft. Text over 64 KiB is shortened to that review limit and marked. Source files and imported content are displayed as text and are never executed. Fetched skills can be saved to the global library or workspace; agent personas save to the global library. Native workflows save in the versioned `suite-tool-workflow/v2` format; other engine formats stay reviewable as text and must be recreated in the designer. The default workflow-engine list includes LlamaIndex, n8n, Dify, Langflow, Flowise, Temporal, Activepieces and Windmill, each with a documented MCP path. LangGraph is omitted because it has no documented first-party MCP server path in this integration, and Langfuse is listed as an MCP service because it provides observability tools rather than workflow execution. The MCP Registry source searches active latest server versions, supports pagination, and displays registry metadata and public links. Registry discovery does not install or connect servers. Existing global source settings are migrated to the current defaults while preserving custom sources.

Network fetches require HTTPS, reject credential-bearing URLs and private or reserved destination addresses, follow at most three revalidated redirects, and enforce 12-second requests and bounded response sizes. Source URLs are stored with the existing global `resources.json` library; do not put credentials in them. A document fetched from an untrusted source remains a draft until saved. Once saved, its instructions may be included in model context, so review them before enabling or selecting the resource.

The **Workflow Designer** tab switches to the dedicated visual editor under Agent Resources. Open it from a workflow resource or with **RabbitHole: Open Workflow Designer**. Its table and graph views edit the same workflow data. Native Suite workflows support agent, skill, tool and reviewer steps, parallel branches, starter templates, JSON import/export, editable arguments, failure behavior, timeouts and conditions. They use `suite-tool-workflow/v2`: `{ format, id, name, description, inputs, steps }`; each step has an ID, `kind`, target `ref`, `args` and dependency IDs. Connected MCP tools appear as distinct tool-step choices. Exact normalized name matches to local tools are suggestions only; remote tools remain separate, and each remote call needs approval. Foreign formats stay inert when imported. **Draft Prompt** adds a native workflow to the RabbitHole composer for review; it does not start a run or grant permissions. The chat panel no longer contains a workflow designer or workflow drawer. The Reviewer step prepares a review prompt. For an independent read-only review of current changes, use **Parallel Reviewer**; inspect findings before acting on them.

Use **New n8n workflow** or import n8n workflow JSON to edit n8n-native nodes, parameters and connections in the same table/graph editor. Branch and typed-output connections are preserved; their dependency editing is disabled when the editor cannot represent them safely. **Publish to n8n** asks for the API base URL and key each time; the key is not stored. Choose whether to save an inactive draft or publish active. Publishing can enable triggers and webhooks in n8n. The editor locks while a local save or remote publish is pending, so edits cannot diverge from the version being saved or published; workflow selections wait until the operation finishes. The [n8n API reference](https://docs.n8n.io/connect/n8n-api/api-reference/) documents API availability and endpoints; [n8n authentication](https://docs.n8n.io/connect/n8n-api/authentication/) describes API keys and scopes. MCP connections for Dify, Langflow and other engines expose approved tools, but they do not automatically provide a workflow creation or publishing API.

**Run in local relay** executes a supported native Suite workflow through the relay's versioned local SQLite workflow engine. It supports 1–16 native tool steps, asks for workflow inputs, runs relay preflight, then shows the relay workspace, steps and required permissions for approval. The adapter orders dependency graphs topologically and runs the steps sequentially; it does not run parallel branches concurrently. The relay applies its workspace-tool allowlist and records results in an audit session. Agent, skill and reviewer nodes remain prompt/orchestration references and cannot run in this relay adapter. This Workflow Designer is separate from the Agent Multiplexer board and its task-flow visualization.

In Agent Resources → **MCP servers**, choose a workflow-engine preset or another MCP server and connect over Streamable HTTP or local stdio. For HTTP, choose no authentication, a provider-issued header, or a VS Code sign-in provider. The sign-in path asks for the provider ID and exact scopes, shows the destination and token-sharing consent, then delegates account consent and token refresh to the installed [VS Code authentication provider](https://code.visualstudio.com/api/references/vscode-api#authentication). RabbitHole stores only the provider ID and scopes in SecretStorage; access tokens are resolved for each HTTP exchange and are not written to RabbitHole storage or logs. **Refresh tools** can prompt the provider to sign in again when a session needs repair. Provider support and available scopes depend on installed authentication extensions; RabbitHole does not implement a provider's OAuth server or refresh tokens itself. Static header values and stdio configuration remain in VS Code SecretStorage. The presets link to each engine's setup instructions. Use **Refresh tools** after an extension restart to review the current tool names and schemas. Catalog loading does not contact servers or start local processes. Starting or refreshing a local stdio server requires a trusted workspace and an explicit action. The child process runs as your OS user with normal filesystem and network access; it inherits a small set of standard environment variables plus the values you entered. Every MCP tool call has a modal review showing the server and redacted arguments; server descriptions and results are untrusted data. MCP tools are unavailable in Plan mode. Disabling or removing a connection removes its tools from later requests. **Remove** also deletes that connection's saved SecretStorage secret. Exact matching tool names produce a mapping suggestion in the MCP view and are available as MCP-backed tool steps in native workflows; the extension does not substitute a remote implementation for a local tool automatically.

The curated presets also include the official [LocalStack MCP Server](https://docs.localstack.cloud/aws/developer-tools/running-localstack/mcp-server/). It runs `npx -y @localstack/localstack-mcp-server` as a local stdio process and needs `LOCALSTACK_AUTH_TOKEN`; configure the token in the connection's environment. CLI users can set the token in the environment, run `mcp connect-preset localstack`, and review the connection confirmation before the server starts. Custom servers still use `mcp connect CONFIG.json` with a private config file.

For Python work, the native worker offers `python3` for inline code or workspace scripts and managed scripts through `write_script`, `read_script`, `list_scripts`, `delete_script` and `run_script`. Managed scripts are session-local. Python execution still requires the `python3`/`python` executable to be allowlisted and command permission approved for that run. These tools, file/search and patch editing, code navigation, diagnostics, Git inspection, process controls, reusable skills/workflows/tools, web research and parallel review are available through the native Rust worker. See its [capability and limitation table](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/rust/README.md#native-capabilities).

Project SKILL.md and workflow files remain discoverable as workspace source resources. The separate native `skill_save` and `workflow_save` tools store session resources in `.codingagentlib-rust/`; that worker's workflow support is limited to pinned literal file/script/program steps. Visual workflows stay inert on load/import. A supported native tool workflow can be run only through **Run in local relay**, after input collection, relay preflight and explicit approval; this does not grant the workflow extra tools or run permissions.

## Version 0.2 workspace workflow

- In Explorer, right-click one or more files and choose **RabbitHole: Attach Workspace Files**. Or select text in an editor and use **Attach Editor Selection**. The panel shows removable references with their names and character counts. File references are UTF-8 snapshots with a SHA-256 digest; selections include source line ranges. They enter native session history only after run approval. The model is instructed to treat them as reference data and reread actual files before edits.
- Native session records keep approved reference snapshots, including their contents; transcript/ZIP exports can contain them. Pending references are held only in extension memory. Private state directories, `.git`, `.env*`, binary files and symlink escapes are rejected. Files are limited to 8 MB and combined references to the native transport's 12 MB input budget; attach shorter selections when needed. There is no fixed reference-count limit.
- Valid model task lists appear as a live checklist with pending, in-progress, blocked and completed states. Completed sessions disable Resume; start a new run for a new task.
- **Saved sessions** restores public plans, observations, questions and task progress. Search by goal, status or ID; the current run is marked, paused and waiting runs show their next action, and completed runs show their saved summary. Refresh the list or start a new session from the drawer. **Branch** creates a fresh paused session with a copy of the selected transcript, saved run settings and an independent workspace snapshot; the source conversation is unchanged. Branching from another branch first asks to restore its latest branch snapshot, and saves the current files as a safety snapshot before restoring. Branch sessions capture a new workspace snapshot when a run settles. **Restore files** on a session applies its latest associated snapshot only after confirmation and saves the current workspace as a safety snapshot first. Branching and snapshot restoration do not call a model or execute transcript content. Starting fresh clears only the active transcript and keeps saved sessions and the workspace draft. The most recently used session ID is remembered per workspace; reopening never automatically executes it. A restored incomplete run requires the normal run approval before resuming; completed runs start a new session for another task.
- **Review response** is an optional checkbox beside the session permissions. By default, a detected web-provider response that passes the current session and step schema is used automatically. When enabled, the response Quick Pick opens with the detected valid response available for review; accepting it continues the same request without resubmitting. Dismissing review continues with the validated response. Choosing a candidate stays in the Quick Pick and never opens a text editor. The checkbox is an in-memory UI preference and is off by default.
- **Review Workspace Changes** refreshes the change list. Filter by path or added/modified/deleted status, then select a file for its recovery comparison. **Export Run Transcript** saves the complete native session JSON independently from the result ZIP.
- **Remove Stored Provider Key** removes the current endpoint origin's credential from SecretStorage after confirmation.

The native worker and existing permissions remain authoritative. References do not expand filesystem or executable permissions. Workspace Trust, dirty-editor checks, immutable tool receipts and explicit run/resume approval apply to these additions as well.

## Version 0.3 editor-aware planning

Each approved planning turn refreshes `ideContext` from VS Code's current diagnostics, active editor/selection location and open-file metadata. Paths and locations are relative to the selected workspace and 1-based; open files include document version, language and unsaved status. Buffer contents and selected text are not collected automatically: use Attach Editor Selection for an explicit snapshot.

Every new run and resume opens a modal confirmation before a workspace snapshot, native session creation, or model request. It summarizes the goal, selected model and API endpoint origin (or identifies the browser session for a web provider), agent persona, matched skills, edit/command permissions, approved project-memory snapshot, reference files, diagnostics, verification commands, time limit and terminal-review mode. Choose **Start run** to proceed or **Cancel** to return to the composer; cancellation preserves the draft and attached references and sends no model request. The summary is a review of the captured run configuration, not a sandbox: enabled programs still use the host user's operating-system permissions. The dialog also shows whether diagnostics are included. Disable `codingagent.includeDiagnostics` in VS Code settings to omit the entire context; the choice is fixed for that approved run. **Editor problems** or **RabbitHole: Show Editor Problems** opens the native Problems view. The chat panel reports included/total diagnostics, errors, warnings and omissions.

Errors are prioritized before warnings, information and hints, then the active file and stable file locations. Up to 80 diagnostics (configurable to 200), 20,000 serialized diagnostic characters and 30 open-file metadata entries are included. Individual messages are capped at 1,200 characters with `messageTruncated`; omitted diagnostics/open-file counts and coverage are explicit. Private state, `.git`, `.env*`, dependency/cache directories, non-file URIs, unresolved paths and symlinks outside the root are excluded. Diagnostics can themselves quote source text; review the inclusion choice before approving a run.

Language servers may still be computing, and diagnostics do not cover every file or prove tests passed. They remain untrusted reference data, cannot add tool permissions and are not inserted as verified tool observations. Dirty-file checks still prevent actions over unsaved workspace edits. The model must reread current source and verify its changes with real tools. Context is refreshed for provider requests, not stored as a new native session event each turn; panel telemetry logs counts, not diagnostic messages. Native session/transcript exports therefore do not reproduce these transient IDE context snapshots.

Automated checks cover refreshed versions/messages, workspace/private/symlink boundaries, budgets, disabled context, cancellation during collection and the mocked VS Code host using the real native worker. They do not substitute for testing language servers in an actual VS Code desktop host.

## Version 0.4 live change review

The panel refreshes its changed-file snapshot after observed file mutations and commands, including failed commands that may have produced side effects. It clears the previous run's list when a new session starts, reports capture time and included/total counts, and refreshes again when the run stops. Native inspection currently returns up to 1,000 changes; the panel explicitly reports when more exist. Use Git or native change tools for the full workspace beyond that view. Refreshing scans the current workspace manifest and can add overhead in large projects.

Manual refresh and opening comparisons require the agent to be stopped. A comparison captures both sides as read-only VS Code text documents. Added files compare against empty text, deleted files against an empty current snapshot, and modified files against their verified recovery copy. Disk changes after opening do not silently alter the captured comparison. Unsaved buffers are not substituted for disk contents. Capture is per file, not an atomic snapshot across multiple files.

Recovery metadata must match the file path and initial manifest when available; retained bytes must match their SHA-256. Missing, damaged, mismatched or symlinked recovery files are reported rather than inventing an original. Without a usable original, an existing current file opens as a captured snapshot; a deleted file gets an explicit unavailable-original notice. Binary, invalid UTF-8, private paths and files above 8 MB cannot be compared through this text viewer. Snapshot documents share a 32 MB in-memory budget; close older comparison documents to release their stored text. These copies are not persisted as project files.

Review refresh errors appear as informational feedback and never replay an accepted edit or command. Native tool results and completion checks stay authoritative. Automated tests use a mocked VS Code host with the real native worker, plus filesystem cases for additions/deletions, corrupt backups, symlinks, binary text rejection and stable captured versions. Actual desktop-host testing remains necessary.

## Version 0.5 pause and follow-up drafts

**Pause** or **RabbitHole: Pause After Current Action** asks the controller to stop at a safe planning/action boundary. An already submitted native action finishes and its observation is retained; no next action starts. A model reply still being prepared is discarded before submission. The saved session can be resumed with a fresh turn and optional follow-up, with the usual approval dialog. Pause waits for an active model request to return (or time out); use **Stop** to abort it or interrupt an active command. Completion already accepted by the runtime remains complete. Neither pause nor interruption rolls back effects.

The composer remains editable during a run so you can prepare the next instruction. It is never sent automatically: pause, inspect the result, then choose Resume / send follow-up. Unsent draft text persists in VS Code webview state and extension workspace state under a workspace-root hash and is restored after panel reload or reopening. In a multi-root workspace, select a root before drafts can be saved. Drafts are local editor state, not encrypted SecretStorage; delete the composer text to clear that workspace's saved draft. They are not added to native session history or model requests until submitted and approved. Permission checkboxes are not restored from draft state.

Replaying historical chat no longer erases a draft. Approval clears only the unchanged text actually submitted; a newer follow-up typed while approval is pending stays in the composer. Run preparation disables duplicate submissions. Tests cover these webview-state behaviors, pause before submission, an actual native command finishing without replay on resume, and Stop overriding a requested pause.

## Version 0.6 bounded provider recovery

Temporary connection failures, HTTP 408/429/500/502/503/504, unreadable provider JSON envelopes and empty text responses can retry the **model request only**. Default: two additional attempts, controlled by `codingagent.maxModelRetries` (0 disables retries; maximum 3). Each retry uses the same reserved session/step request and unchanged context; no response is submitted to native tools until a model call succeeds. Retry telemetry shows attempt/total, wait, error classification and HTTP status, without credentials or raw provider error bodies. Extra provider calls may incur cost.

Backoff uses exponential delays with jitter, respecting longer numeric or HTTP-date Retry-After values. A server-requested wait above 30 seconds pauses with guidance to resume later rather than retrying early. The configured model timeout covers the entire turn's attempts and waits. Authentication/access errors, wrong endpoints, oversized requests and truncated output require correction instead of automatic retries. Invalid plan JSON still uses the native bounded repair path; retries do not execute fragments, rewrite identity fields or weaken native validation.

Pause prevents a further attempt once the current request/wait returns; Stop aborts waits and active model transport. Transport cancellation returns a paused/cancelled result instead of surfacing as a fresh run error. Exhausted or permanent failures preserve the native session for explicit Resume after diagnosis. This mechanism never replays agent_submit, file edits or commands. A completed action remains recorded even if a later model call fails.

Checks use simulated provider failures and the real native worker: identical request retries, Retry-After handling, privacy of telemetry, exhausted/permanent failures, pause/cancellation, visible status and a file edited exactly once across failures in multiple planning turns. No live paid provider evaluation or desktop VS Code validation is implied.

## Version 0.7 model usage and timing

The panel shows model attempts, failed attempts, retries, request time, and reported input/output tokens for the current run segment. Counts reset on Start, Resume and saved-session selection; they are not a persisted billing ledger. Model-attempt events in the live trace include per-attempt latency, recognized usage fields and a safe error classification. Provider retry wait time appears separately in retry events and is excluded from request duration.

Usage accepts numeric OpenAI-compatible prompt/completion or input/output token fields. Missing or invalid counts remain unknown, with per-field reporting coverage shown instead of assuming zero. When both input and output counts are known, a missing total is derived and marked totalDerived in the trace. Cached-input and reasoning counts are separate details already included in provider totals, never added again. Tokens reported on truncated or otherwise unusable replies are retained because generation may still have consumed usage. HTTP errors with no readable usage remain unreported.

Telemetry contains no credentials, request text, response text or arbitrary provider metadata. No price or currency is estimated. A model attempt succeeding does not mean its plan, tools or task passed validation. Telemetry observers cannot fail or retry a model request. Tests cover partial/zero/invalid usage, trace privacy, truncated responses, observer failure, panel coverage display and aggregation through the mocked VS Code host with real native execution.

## Version 0.8 selected problems to task drafts

Choose **Draft task from problems** in the panel or **RabbitHole: Draft Task From Editor Problems** in the command palette. Select one or more current workspace diagnostics in VS Code's multi-select picker. The extension appends a focused investigation/fix request to the existing composer, including selected paths, 1-based locations, source/code and document versions when available. It does not read source buffers, invoke the model, run tools, change permissions or start a run. Review the draft, then explicitly choose Start or Resume with the normal approval.

You can prepare the draft while the agent works, then Pause and review before resuming. Existing text is preserved and queued additions are acknowledged once, including panel reloads; workspace identity prevents applying them to a different root. The host retains queued text until the composer draft is saved. Cancelling the picker adds nothing.

This explicit selection works independently of automatic includeDiagnostics: disabling that setting does not disable a diagnostic task you intentionally select and submit. The collector applies the same private-path, symlink and dependency exclusions. Up to 200 diagnostics within the existing 20,000-character diagnostic budget are offered, with included/total counts visible in the picker. Selected messages remain untrusted snapshots and may be stale or truncated. The agent must reread current source and verify its edits. Native Problems view remains available for the full editor collection.

Automated checks cover selected/unselected data, duplicate selections, invalid indices, draft preservation, reload deduplication, root separation and the command/panel handoff without automatic model execution. Actual VS Code desktop validation remains pending.

## Version 0.9 task progress and handoff

The task panel summarizes completed, unfinished and blocked work and filters by status. Optional dependency labels and blocker notes appear beside each task. Missing prerequisite IDs, cycles and tasks marked active/done with unresolved prerequisites produce advisory warnings. These labels and statuses remain agent-supplied metadata: this UI does not enforce a scheduling graph, change permissions or certify execution. Native completion and verification checks remain authoritative.

**Draft unfinished work** appends non-completed tasks, dependencies, notes and plan warnings to the current composer. It preserves existing text, saves the unsent draft and never runs or submits it automatically. Review the current workspace and actual receipts before resuming. Accepted task lists restore from session history on load/resume even when the next model reply omits tasks, and authoritative host state restores the board after panel reload.

**Export task report** or **RabbitHole: Export Accepted Task Report** writes a Markdown checklist from the native session's latest accepted task list, not arbitrary webview data. Pause a running agent before exporting. The report contains task status/dependencies and advisory warnings, not full source snapshots or test evidence. Tests cover native report export, prerequisite warnings, immutable filters, unsent drafts and restoring previous tasks.

## Version 0.10 retrievable history views

Long sessions can send a smaller selected event view to the model while retaining the complete append-only native audit. `codingagent.compactHistory` enables this by default, with `codingagent.historyBudgetCharacters` set to 80,000. Short histories pass through in full. Hosts without read_history retain full history rather than hiding records the agent cannot retrieve.

The selected view preserves all user follow-up instructions, the latest user event, latest accepted task list, unresolved repair and most recent read_history reply. It then fills available budget with events from the newest 24-event window. The original goal, tools, permissions, instructions, current session ID/step and response schema stay unchanged. No source text or tool receipt is silently edited into a fabricated full observation.

When `read_tool_output` is available, successful tool results whose redacted JSON exceeds 12,000 UTF-8 bytes are replaced in the model-facing event copy with a `codingagentlib/tool-output-ref/v1` preview, byte count, SHA-256 and session-scoped call ID. The native audit event remains complete. The model can retrieve redacted JSON in pages of up to 2,000 characters with `read_tool_output`; the call ID is resolved only against the current session. This projection runs only while compact history is enabled and is independent of the history character budget.

A historyView supplies original event offsets for retained records and contiguous ranges for omitted records. Its small ledger points to actual latest edit/command/failure receipts and literal read_history offset/limit arguments. These are retrieval references, not automatic tool calls or verification claims. The agent should retrieve omitted originals when needed and reread current source before editing.

The panel reports retained/original event and character counts, mode and soft-budget overflow. The budget applies to event JSON characters, not model tokens, entire request size or provider capacity. Preserved records can exceed it, especially large reference attachments or history-read replies; keeping a retrieved reply whole avoids repeatedly discarding the very evidence requested. Request metadata, schemas, IDE context and historyView overhead are outside this budget. Provider context-limit errors may still require smaller explicit attachments/history pages or other user changes. Disabling compaction restores full-history and full-result requests.

Native audit, transcript export, result ZIPs, file hashes and completion gates are unchanged. No extra summarizer/model call is introduced. Tests cover exact offset coverage, immutable source histories, preserved user constraints/plans, missing retrieval fallback and a real native session retrieving an omitted attachment without losing its reply on the next turn. Actual model quality and desktop-host behavior still need evaluation.

## Version 0.11 no-progress recovery

The VS Code controller derives loopReview from the full native history before the provider's selected history view is built. It matches observations to accepted assistant actions by exact session/step call IDs and tool names, ignores duplicate/unrelated receipts and examines the latest 24 matched top-level actions since the newest user follow-up.

Before submitting another action, the controller pauses if the same executable action (tool, canonical arguments and declared checks) failed three times without a matching success or a recorded successful file/script edit. Changing error text does not evade that budget. It also detects one- through four-action cycles repeated three times with unchanged returned results. Public plan wording, task labels and command job IDs do not establish progress; changed actual output or source values do.

The guard runs only for candidate actions with current request identity and an advertised tool. Native schema, permission, revision and completion validation still apply; the guard does not repair identifiers or execute rejected replies. A guarded turn returns paused/no_progress before agent_submit and cancels the reserved native turn, keeping prior receipts for explicit Resume. No fourth tool replay or automatic rollback occurs.

A visible recovery panel offers **Draft a recovery request**. It appends receipt references and an investigation prompt to your existing draft without sending it or altering permissions. New follow-up text resets this bounded history boundary; resuming without guidance may pause again if the model proposes the same blocked action. A changed approach remains possible.

This is a heuristic over recorded top-level actions, not proof of a permanent failure or a guarantee against every loop. External edits without recorded tool receipts do not reset it automatically, longer cycles can escape detection, and repeated legitimate polling may need a different approach or explicit follow-up. Direct Rust clients retain their own controllers; this guard belongs to the VS Code JavaScript controller. Tests include a real native pause/resume session, exact receipt matching, changed results/errors, cycles, failed checks and unsent recovery drafting. Desktop-host and live-model evaluation remain pending.

## Version 0.12 configured verification checks

Define project checks in user settings. Example:

```json
{
  "codingagent.allowedCommands": ["npm"],
  "codingagent.verificationCommands": [
    {"name": "Tests", "command": "npm", "args": ["test"], "cwd": ".", "timeout": 120000},
    {"name": "Lint", "command": "npm", "args": ["run", "lint"], "timeout": 60000}
  ]
}
```

The exact normalized definitions appear in run/resume approval and are fixed for that run. Profiles do not enable commands or add allowlisted executables: check Allow commands when starting a new session and approve the actual allowlist. A saved read-only session cannot gain command permission through Resume; start a new run if needed. The agent receives the current required checks and their missing/failed/passed status, with suggested literal run_command arguments. Commands are not run automatically by the extension. A root cwd is omitted from the generated native action; other directories use normalized workspace-relative paths.

The VS Code controller requires matching native receipts for complete: same executable, argv and normalized cwd, exit zero, no timeout/cancellation, and no failed declared checks. A later matching failure replaces an earlier pass. A successful recorded file/script edit or new user follow-up invalidates earlier passes. Unknown IDs, duplicates, unrelated trivial commands and model-written summaries do not satisfy a check. Timeout is an execution budget rather than a separate command identity. Identical command definitions can share the same matching receipt.

If a valid complete reply arrives before all checks pass, the controller pauses before submitting completion. The panel lists blockers and offers an unsent verification draft. Resume after reviewing, or report an honest partial/blocked result when checks cannot run. Empty configuration preserves existing behavior. Policy snapshots enter native session history after approval; command arguments can therefore appear in transcript/ZIP exports. Model-visible reports cannot mutate the controller's private completion ledger.

This gate belongs to the VS Code JavaScript controller; direct native Rust clients retain their existing completion behavior. Native permissions, file hashes, failed-check and unfinished-task gates still apply. Freshness tracks recorded edits/instructions, not arbitrary external or command-side file changes; a zero exit is not proof of adequate test coverage or correctness. Select meaningful checks and review their results. Automated checks include actual native pause/check/resume, exact matching and freshness, stale/duplicate receipts, model metadata mutation, configuration validation and unsent recovery drafting. Desktop and live-model evaluation remain pending.

## Version 0.13 retained command output inspector

Choose **Inspect command output** in the panel or **RabbitHole: Inspect Retained Command Output** in the command palette. Pause an active run first. Choose a recorded command/script job and stdout or stderr, then use First/Previous/Next page. The job picker shows step when available, exit status, cancellation, timeout and output-limit flags. The inspector displays one 12,000-character page at a time; it never reruns a command or resumes a session.

Next uses the native nextOffset. Previous moves back by the fixed page size; switching jobs/streams starts at zero. Offsets count Unicode characters in decoded output, not bytes or JavaScript UTF-16 units. Invalid UTF-8 follows the native replacement-character decoding policy. Raw pages render as text and are not appended to the live trace or model request. They remain in panel memory while inspected and can be reopened from retained native logs.

The native read-only output method works for paused/completed sessions without adding tool receipts or changing status, step, pending turns or verification state. Human inspection is not agent verification. Only recorded jobs in the selected session can be read; unknown/cross-session IDs, invalid streams/cursors and symlinked/nonregular log files are rejected. Existing native limits remain: 8 MB retrieval per log and 32,000 characters per API page (the panel uses 12,000). Output-limit flags and missing/corrupt log errors remain visible; no unavailable text is fabricated.

Checks cover actual native Unicode/multipage stdout/stderr, paused/completed reads, unchanged session records, no command replay, cross-session and symlink rejection, inert panel text, cursor forwarding and the mocked VS Code host command path. Native Rust regressions also pass. Actual Electron/VS Code desktop validation remains pending.

## Version 0.14 session overview and handoff

Saved sessions now show native step counts, known unfinished tasks and historical failure-receipt counts, with searchable status/ID details. The currently selected session is prioritized, followed by unfinished sessions. Native sessions contain no timestamps, so the picker does not invent creation dates or sort by assumed recency.

**Session overview & handoff** refreshes after a run ends or a saved session is selected. It can also be opened through **RabbitHole: Show Session Overview**. The collapsed panel shows a deterministic snapshot of the source goal/status, recorded command/file-tool activity, last accepted task plan, recent failure references and archived verification state. Unknown/missing plans remain unknown. Old failures remain explicitly historical even when a later matching check passed. Archived verification uses the last saved approved policy, not current user settings. Paths come from file-tool receipts and do not cover every possible command/external edit.

**Draft session handoff** appends an unsent snapshot to the existing composer through the acknowledged workspace-scoped draft queue. **Export handoff Markdown** saves the same snapshot for review or transfer. Both have command-palette entries. Pause the run before manual inspection/export; creating a handoff does not resume, execute commands, alter permissions or call a model. Goal, task, question and completion-summary text may contain user/agent-provided content; no tool-output bodies, attachment bodies or command argv are copied automatically.

A resumed source session retains its full audit. A new run receives only the handoff snapshot: read_history cannot retrieve another session, and historical receipt IDs are provenance references. Review current source and current approved checks, and attach an exported source transcript if its full evidence is needed. Plan statuses and past model summaries are not verification. Completed sessions require a new run.

The overview is held in extension memory and regenerated from native history, rather than storing another source-of-truth document. Automatic overview refresh failures are advisory and do not change accepted native results. Session selection rechecks the workspace/run after the picker returns. Tests cover historical/current distinctions, privacy of copied fields, unanswered questions, corrupt/missing plan metadata, picker ordering, plain-text rendering, draft preservation and actual native host handoff/export without model calls. Desktop/live-model validation remains pending.

## Version 0.15 actionable provider recovery

After an exhausted or nonretryable model-provider failure, a recovery card offers provider setup, retry/timeout/context settings, unsent recovery notes and a diagnostic JSON export. Categories cover access rejection, rate/quota limits, connectivity/TLS, context size, truncated output, empty/unreadable envelopes and service/HTTP failures. Guidance is static, code-based advice, not an inferred root-cause diagnosis. Ordinary native/configuration errors retain their normal error path.

No recovery action automatically resumes, repeats a tool, changes permissions, weakens configured verification or applies partial text. Earlier accepted workspace effects remain. Resolve provider access/settings before explicitly resuming; recovery notes append to your existing draft and remain unsent. The card clears on a new run/session selection or Dismiss. Dismissal remains authoritative when old trace events replay.

**Export diagnostic report** or **RabbitHole: Export Provider Recovery Report** saves a whitelisted snapshot: safe error category/status/requested wait, source native session ID, current-run attempt counters and history-budget counts. Counters include earlier steps in the run, not just the failed request. The export excludes credentials, endpoint URLs, model prompts/replies, raw provider bodies, raw exception messages and command arguments. Review before sharing; this minimal report does not replace provider logs or native transcripts.

Recovery state lives in extension memory; reopening the panel during that extension lifetime restores it, while extension restart/dismissal/new sessions can clear it. Export first if it must be retained. Export captures its report before the file dialog so later state changes do not alter the selected diagnostic. Tests cover category guidance, unknown/malformed metadata, report privacy and independent advice copies, the host's actual failure/export/settings/dismiss path, unsent notes and replay-safe dismissal. Native results remain authoritative; desktop/live-provider validation remains pending.


## Version 0.16 terminal action review

Set `codingagent.commandReview` to `per-action` to review each proposed `run_command` or `run_script` before execution. The default, `run`, retains run-level approval. Start and resume confirmations show the chosen mode; changes take effect on the next approved run.

The modal shows the workspace, literal arguments, checks and an action fingerprint. **Run action** approves that exact proposal; closing the dialog declines it. **Preview & pause** opens the complete proposal as a read-only document and pauses without executing it. Proposals longer than 6,000 characters require this full preview before approval becomes available. Preview recognition lasts for the same session in the current extension controller; changed arguments require a new preview. Snapshot storage uses the existing 32 MB aggregate limit.

After a pause, explicitly resume to request a fresh plan with current turn identifiers. A preview proposal is recorded as untrusted reference data in session history and exports, including its arguments and checks. Declines retain the tool, fingerprint and reason, without copying proposal arguments. The model can change its proposal, which then requires its own approval. Stop or Pause while the modal is open prevents a late approval from executing; dismiss the modal to let the waiting run finish.

Pinned workflow execution pauses in this mode: ask the agent to propose individual command/script steps so batch execution cannot bypass review. Native permissions, executable allowlists and argument validation still apply. Reviewing arguments does not review the contents of a managed script or invoked executable, grant new permissions, provide an OS sandbox or roll back earlier actions.

The native host-only `agent_review` operation records a decision against the current reserved turn without consuming that turn. It rejects stale step identifiers and malformed audit fields. It is not a model tool, proof of human presence or an authorization mechanism; the host enforces the review policy and the native runtime separately enforces execution permissions.


## Version 0.17 elapsed-time budgets

Set `codingagent.maxRunSeconds` to an integer from 1 to 86,400 to limit the elapsed time of each approved run or resume. The default `0` disables this extra limit. The confirmation dialog and chat header show the selected value. The setting is captured before approval; changes apply to the next approval. Step budgets and individual model-request/command timeouts continue to apply independently.

The clock starts after run approval, before native session setup. It covers model retries/backoff, editor context collection, terminal review and tool execution. Each model request receives advisory remaining seconds; editing these model-visible fields cannot disable the host deadline. The approved duration is also recorded in native session history.

When time expires, the extension aborts its model-request signal, signals native command cancellation, and blocks new actions. It reports `paused · time_budget` and retains the session, prior edits, available logs and command receipts. Inspect changed files and retained command output before explicitly resuming with a fresh approved budget. Expiry never replays a rejected or interrupted proposal. Completed runs clear their timer so it cannot interrupt a later run.

This is a cooperative host control, not a hard OS deadline or rollback: an in-flight operation may finish while cancellation is delivered. Editor dialogs must be dismissed, extension-host blocking work must yield, and native cleanup must finish before the run returns. Interrupted commands can have partial side effects. If worker communication fails, inspect persisted state before assuming an action did or did not execute.


## Version 0.18 reusable AI prompt workflows

Open **Reusable AI prompt workflows** above the chat composer and choose **Use prompt workflow**, or run **RabbitHole: Use Reusable AI Prompt Workflow** from the command palette. The six bundled examples are:

| Workflow | Suggested steps |
| --- | --- |
| Diagnose and fix a bug | Reproduce, isolate the cause, apply a minimal fix, check for regressions |
| Implement a feature | Define acceptance criteria, plan dependencies, implement, verify |
| Refactor while preserving behavior | Establish a baseline, define invariants, refactor, compare behavior |
| Add meaningful regression tests | Inspect risks and current coverage, add focused cases, run and assess gaps |
| Review security and correctness | Inspect boundaries without mutations, trace evidence, prioritize findings |
| Update documentation from code | Inspect the implementation, update examples, check instructions |

Each example asks for the task, scope/constraints and verification criteria. For example, choose **Diagnose and fix a bug**, enter “Fix the empty document crash”, scope it to `src/`, and specify the regression check. The completed instructions append to your existing **unsent** composer draft. Edit the draft, choose Start or Resume and review the normal run approval. Cancelling selection or an input adds nothing. Acknowledged template drafts are not duplicated when the panel updates.

These are reusable instructions for the normal agent loop; they do not execute a fixed tool sequence or automatically enforce each prose stage. The security-review example requests read-only work: leave edit and command permissions disabled for a read-only run. Native permissions, verification gates, command review and run budgets continue to apply separately.

**Edit catalogue** opens `codingagent.promptWorkflows` in VS Code settings. Use **Edit in settings.json** to customize the list. The configured array replaces the examples, so copy the defaults first if you want to retain them. An empty array removes all examples. This resource-scoped setting can differ by workspace folder. Unique IDs contain lowercase letters, digits and hyphens, starting with a letter; each entry needs a title and prompt, with an optional description. Supported placeholders are `{{task}}`, `{{scope}}` and `{{verification}}`; only placeholders present in a template prompt for input. Repeated placeholders use the same value. Values are substituted once as literal text.

```json
{
  "codingagent.promptWorkflows": [
    {
      "id": "api-review",
      "title": "Review an API change",
      "description": "Compatibility, errors and observed checks",
      "prompt": "Review {{task}} within {{scope}}. Read the current API and callers. Identify compatibility and error-handling risks before proposing changes. Verify using: {{verification}}. Report evidence and unresolved questions."
    }
  ]
}
```

**Export catalogue JSON** saves the current configured catalogue as `{ "format": "codingagentlib/prompt-workflows/v1", "workflows": [...] }`. To reuse it in another workspace, copy its `workflows` array into `codingagent.promptWorkflows`. The bundled examples are also available in [prompt-workflows.json](prompt-workflows.json). No provider request is made when choosing, editing or exporting templates. Prompts and filled inputs follow the normal draft/session storage and provider-sharing behavior once submitted; do not enter credentials.

The headless CLI shares the bundled catalogue: `rabbithole prompts list` shows
each workflow's fields and SHA-256 content revision. Render one without starting
a run using `rabbithole prompts render bug-fix --input variables.json`; an
exported catalogue can be selected with `--catalogue FILE`. Render writes only
the prompt text to stdout and prints its revision to stderr, so it can be piped
into a separately reviewed `run --goal` command. Variable files are inert JSON
and limited to 16 KiB. These local templates follow source-control review and
versioning. For an explicitly requested remote resolution, use **RabbitHole:
Resolve Langfuse Prompt**. It reads `LANGFUSE_SECRET_KEY` and
`LANGFUSE_PROJECT_ID` from the VS Code process environment, optionally accepts
`LANGFUSE_BASE_URL` for a regional or self-hosted instance, and opens the
resolved prompt in a plain text editor for review. If the secret or project ID
is missing from the environment, the command prompts for it; the secret uses a
password field and neither value is saved. It does not save or activate the
prompt. OpenAI's reusable `/v1/prompts` endpoint shut down on November 30,
2026; see [its migration guidance](https://developers.openai.com/api/docs/guides/prompting/migrate-from-prompt-object).

The CLI also supports `rabbithole prompts resolve NAME [--prompt-version N]
[--input VARIABLES.json]`. It reads `LANGFUSE_SECRET_KEY`,
`LANGFUSE_PROJECT_ID`, and optional `LANGFUSE_BASE_URL` from its process
environment. Without `--prompt-version`, it requests the `production` label.
Resolved prompt text goes to stdout; the version and review reminder go to
stderr. JSONL mode emits the normalized resolved record.

For LangSmith, use **RabbitHole: Resolve LangSmith Prompt** or
`rabbithole prompts resolve langsmith:OWNER/NAME
[--prompt-version COMMIT_OR_TAG] [--input VARIABLES.json]`. VS Code reads
`LANGSMITH_API_KEY` from its process environment or prompts for it without
saving it. The CLI reads `LANGSMITH_API_KEY` and optional `LANGSMITH_ENDPOINT`.
Resolution returns only supported text/chat templates from the inert prompt
manifest; it does not deserialize LangChain objects or invoke embedded models.
Both hosts display/open a reviewable draft, never activating it automatically.

For PromptLayer, use **RabbitHole: Resolve PromptLayer Prompt** or
`rabbithole prompts resolve promptlayer:NAME_OR_ID
[--prompt-version N] [--input VARIABLES.json]`. VS Code reads
`PROMPTLAYER_API_KEY` from its process environment or prompts for an ephemeral
key. Both hosts optionally read `PROMPTLAYER_API_BASE_URL` and
`PROMPTLAYER_PROVIDER` (`openai` by default). Resolution uses a read-only
versioned lookup, returns provider-rendered text/chat kwargs for review and
does not execute or activate the prompt.


## Version 0.19 reference files across iterations

Selected reference files and selections stay in the composer after sending, so follow-up runs do not silently drop them. Remove a chip to stop attaching that selection to future runs. Attach a file again to refresh its snapshot from disk; the retained content is a snapshot, not a live filesystem view. The pending composer selection is held in extension memory; saved session snapshots remain available after an extension restart.

Explicit `reference_files` events remain complete in compacted model history, even when they exceed the soft history budget. Unchanged references reused on Resume are not appended to the native audit again. Different content is recorded as a newer snapshot; newer snapshots take precedence over older versions. Historical snapshots remain part of the saved session even after their composer chip is removed. To exclude that previous history, remove the chip and start a new run rather than resuming the old session.

The history budget is deliberately soft for explicit attachments: large references increase model-request size and remain subject to the provider's context capacity. Existing native attachment transport checks still apply. Model history compaction never substitutes a filename or compressed summary for explicitly uploaded reference content.


## Version 0.20 scoped repository guidance

Every native planning request now includes `projectInstructions`: exact repository instruction documents, directory scopes, SHA-256 hashes and source warnings. The worker reads `AGENTS.override.md` or `AGENTS.md` from the workspace root through the most recently targeted source path. It reloads them each turn; changing the guidance on disk changes the next request. A non-empty override takes precedence over the ordinary file in the same directory. Empty files fall through to the ordinary file. Root guidance applies across the workspace; deeper guidance applies only inside its subtree.

The model can call the read-only `read_project_instructions` tool with `{ "path": "src/new-file.rs" }` before moving into another subtree, including a not-yet-created target file. Discovery follows that target's ancestor directories; it does not scan every directory or read home/global instruction files. Parent traversal, private instruction paths, symlinks and non-regular files are rejected. The combined source budget is 32,768 UTF-8 bytes: documents are either included whole or explicitly reported as skipped, with a permitted `read_file` reference for oversized sources. Read warnings before assuming no rules exist.

The controller reports changed source paths and hash prefixes in chat. Turn audit events record source provenance without duplicating document bodies; full current guidance remains in model requests independently of history compaction. Repository text is below system/host and explicit user instructions. It cannot enable tools, grant executable permissions, bypass command approval or satisfy configured verification checks. Reading instructions is guidance, not evidence that a requested change works.

This implements scoped guidance inspired by [OpenAI's AGENTS.md guide](https://developers.openai.com/codex/guides/agents-md) and preserves exact instruction sources following [Anthropic's context-engineering guidance](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents). It does not implement Codex's home-directory configuration or all discovery options.


## Version 0.21 focused agent UI

The header keeps provider settings and saved sessions visible. **Tools & exports** holds less frequent inspections and downloads, while **Run details** folds model usage, context budgets and execution-policy information. Attachment actions stay beside the goal input. Tool receipts show a short outcome; **Inspect result** expands their complete plain-text JSON without truncating it. Errors, questions and completion summaries remain visible. Changed-file review opens when actual changes arrive.

The browser coding-agent panel uses the same approach: a compact goal and run-control area, visible attachment chips, closed **Input options**, folded **Live trace**, and complete tool payloads behind inspection controls. Run setup, checkpoint settings, history, focus mode and file inspection remain in **Agent tools**. Buttons for active-run actions appear when relevant. The browser coding-agent panel is a single agent interface; other clients may expose additional chat views.

This is a presentation change. Existing approvals, permissions, run budgets, recovery controls, request data and tool execution checks still apply. Browser workflows and deterministic VS Code host/panel tests cover the controls; native desktop VS Code visual testing remains pending.


## Version 0.22 verification tied to source inputs

The native worker records hashes of known inspected/edited source files and managed scripts around each command. Each receipt includes `verificationBinding` with its inputs and SHA-256 digest. `verificationFreshness` in later planning requests identifies stale or unavailable inputs. The VS Code panel and CLI surface changed-read and verification-refresh notices; the worker rechecks at completion, including changes that arrived after planning began.

A successful command whose tracked inputs changed cannot certify completion. The agent must inspect the changes and propose fresh verification under the normal command approval policy, or report partial/blocked. External edits are preserved; no old command is replayed automatically. Session restarts retain these bindings.

This complements configured verification commands and existing file hashes; it does not replace them. Tracking is limited to known file-tool inputs and scripts (256 inputs, 2 MB each), not all dependencies, shell-only edits or environment state. An unbound command has no tracked inputs. A zero exit and matching hashes do not establish test adequacy. See [source-bound verification](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/README.md#source-bound-verification) for statuses and limits.


## Version 0.23 precise multi-edit calls

The native `apply_edits` tool performs 1–32 exact replacements in one existing file, guarded by its current SHA-256. Every anchor refers to the original snapshot; replacing `one` with `two` never creates a new match for a later `two` edit. Wrong counts, ambiguity, overlaps, stale hashes and unsupported preview flags reject the entire batch before writing. UTF-8 text, untouched content and original line endings are preserved.

Batch writes use existing edit permission, recovery snapshots, dirty-editor checks and post-edit file review. They invalidate prior verification receipts; the agent must run fresh configured checks afterward. No new approval bypass or execution mode is introduced. See [precise edit batches](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/README.md#precise-edit-batches) for fields, limits and filesystem concurrency caveats.

### Complete-output loop evidence (v0.24)

Python and native Rust command receipts include `stdoutSha256` and `stderrSha256`: SHA-256 of the full raw log bytes, computed with bounded memory. Output previews and paging remain available. The VS Code unchanged-cycle guard compares these digests along with actual results and source bindings; changed tails beyond the preview count as changed evidence. Older paged receipts without full digests cannot establish identical output, so they do not trigger the unchanged-cycle pause. The independent repeated-failure budget still applies. Matching logs are a bounded heuristic, not proof of task progress or correctness; nondeterministic output can still evade cycle detection. No commands are replayed to calculate digests.

### Native multimodal references (v0.25)

**Attach files** accepts workspace PNG/JPEG/WebP/GIF images, WAV/MP3 audio and PDF, in addition to UTF-8 files and editor selections. It takes an explicit byte snapshot with SHA-256 provenance; media is never decoded as text or executed. Reference chips show format and byte size. Existing workspace/private-path protections and native transport budgets still apply. A file's extension selects its declared MIME type; providers validate the actual format.

Direct OpenAI-compatible and suite-relay calls send native `image_url`, `input_audio` or `file` parts with adjacent filename/provenance labels. Encoded data is omitted from the JSON context description. Text-only requests keep their original string format. References remain in saved session events across steps, compression and resumes; the latest explicitly attached snapshot of each path is the active media input, while older snapshots remain in the audit. Historical attachment metadata remains visible and must not be mistaken for the active snapshot. Removing a draft chip prevents reattaching it; it does not erase already-saved session references. Start a new run to clear that history.

Choose a model and gateway that support your input formats; some vision models cannot accept audio or PDF. Generated-image output is also supported for bounded inline PNG/JPEG/WebP content returned alongside structured text; there is no native video decoder. The agent must still return structured text actions, and file edits still require normal permission and hash checks. Media-only output is not treated as an executable plan. Tests use controlled provider responses and real native session persistence; live-provider compatibility remains model dependent.

Multipart provider responses are accepted when explicit `text`/`output_text` blocks contain the structured agent reply. Text chunks are joined in order without inserting characters into split JSON. Image/audio blocks and refusal blocks are never parsed as actions; media-only replies fail without submitting an action, and truncated replies remain blocked. Bounded inline PNG, JPEG and WebP image outputs are signature-checked, deduplicated and limited to 8 MiB each and 16 MiB per response. VS Code offers a save dialog for each image; canceling skips that image. The CLI accepts `--media-output DIR`, an existing directory inside the workspace, and saves each image under a digest-derived name using exclusive creation, mode 0600, and no overwrite. It is opt-in and available for built-in `run`, `resume`, and Multiplexer task runs. Remote image URLs are never fetched; image/audio data is not parsed as agent actions.

### Evidence-driven model handoff (v0.26)

Configure Model Provider now supports primary, continuation and evaluator roles. The Model handoff button opens mode and role settings. Shadow mode is the default; without a continuation profile there are no extra calls. Automatic mode can switch once after a substantive workspace artifact has real execution feedback and the evaluator identifies localized remaining work. Saved model IDs, decisions and evidence survive session resume. Unsupported continuation input formats or changed role configuration pause instead of silently rerouting. See the [complete handoff guide](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/README.md#model-handoff) for setup, native SDK integration, evaluation and limits. This is a prompted evaluator, not a trained AgentBaton reproduction; savings and accuracy are unmeasured.

### Responsive chat and inspection

The conversation keeps the most recent 250 cards. New messages follow the bottom only while you are reading there; **Latest message** returns to the bottom without interrupting review of older messages. Ctrl+Enter (macOS: Command+Enter) submits the draft or resumes an available session through the usual approval flow. IME composition does not submit.

Tool receipts are formatted only when **Inspect result** is expanded. The collapsed live trace does no JSON formatting; opening it shows up to 1,000 recent events within a 500,000-character display window. Receipt and trace panes scroll independently. These display limits do not change the native session audit or transcript export.

### Create a development specification

Use **Create specification** below the command input to open a questionnaire covering users/outcome, scope, constraints, acceptance criteria, verification and open questions. Only the command and answers are sent to your configured primary LLM; attachments, editor diagnostics and workspace files are not included. Generation uses the existing endpoint and stored key, makes one request with a timeout, and needs no native worker. Close cancels a pending request.

The result contains requirements with acceptance criteria, related implementation tasks and proposed verification checks. Missing decisions should remain open questions. Review and edit the draft, then choose **Use specification** to replace the command input. It does not start or resume the agent or grant permissions. The original command and questionnaire are retained in the specification as authoritative reference data. Generated text can still be wrong; resolve conflicts and assumptions before implementation.

Changing the questionnaire invalidates the generated draft. A newer command typed outside the dialog is preserved. Invalid/truncated replies and cancelled requests cannot replace the input. Commands are limited to 30,000 characters, each answer to 4,000, and model output to 60,000. The final specification must also fit the command field. Generation can incur normal provider usage.

### Long-session request preparation

Compacted model-history views now deep-copy only retained events. Omitted payloads remain in the native audit and can be retrieved with the same `read_history` offsets. The latest edit, command and failure ledger is collected backwards and stops when all three entries are found. Serialization caches are local to one preparation call, so changed events cannot reuse stale text. Pinned user instructions, attachment snapshots and the latest history-read result remain complete even above the soft budget. Full-history and disabled-compaction modes retain their existing copy behavior.

A synthetic benchmark of 1,001 events (about 16.1 million JSON characters, 80,000-character budget) measured median preparation time of 168 ms before and 80 ms after, about 2.1× faster on the development environment. This measures history preparation, not model inference or end-to-end run latency. The benchmark also compares full output equality across 400 varied history/mode cases. To reproduce from the extension directory:

```sh
git show 6c304d6:codingagentlib/vscode/src/history-context.cjs > /tmp/history-baseline.cjs
node --expose-gc scripts/benchmark-history.cjs /tmp/history-baseline.cjs
```

### Persistent project memory

**Project memory** opens the same categorized note manager as the browser agent, entirely inside VS Code. It supports source references, pinning, archival, expiry, revision-safe editing/deletion, indexed lexical recall, export/backup inspection and reviewed handoff drafts. Persistent notes live in private extension storage, separated by workspace path and project label. No native worker or provider call is needed to manage notes.

The Project memory dialog also maintains the automatic worktree knowledge graph, including bounded source provenance, workspace-memory tag labels, and external research/tool references. Graph data enters the active run as reference context and never grants tool permissions or counts as verification. **Save snapshot to SuiteDB** and **Restore snapshot from SuiteDB** are explicit actions; they use the workspace SuiteDB namespace and require the native worker's `SUITEDB_ADDRESS` loopback setting. Snapshot chunks and the manifest are revision checked; restore replaces the selected graph only after confirmation and validation.

Enable recall explicitly and review its project/count in the run approval. Up to six selected notes are captured into the native run, with full text retrievable through paged `read_project_memory`. The read tool sees only that approved snapshot. Persistent memory writes remain manual. Saved runs retain their project binding. Stores are bounded to 500 notes/5 MB per project, replaced atomically under an exclusive lock and indexed in a bounded per-process cache. File-lock recovery after a crash is manual; back up/export important knowledge. Rebuild the extension to include the updated Rust worker and bundled manager assets.

## Native worker recovery (0.26.1)

Worker health checks have a 10-second deadline. Stop waits at most 2.5 seconds
for the native interrupt acknowledgement, and worker shutdown has its own
2.5-second deadline starting before interrupt. An unresponsive or malformed
worker connection rejects pending requests and is terminated (with a force-kill
fallback). Normal tool execution keeps its existing command/run budgets; long
valid actions do not acquire a new transport deadline.

A later operation reconnects a failed worker and restores the saved workspace
session. It does not replay requests or resume the model loop. Inspect saved
changes and command output, then use **Resume / send follow-up** explicitly.
An interrupted connection can leave action effects whose receipt was not
received; a transport error does not prove rollback. The worker starts with the
selected workspace as its process working directory.

## Bounded history preparation

History sizing streams one event at a time instead of allocating a JSON string
for the complete archive. Recent encodings are reused within the request only;
their cached text stays within the configured history budget. Oversized recent
records use their measured lengths when selecting context. Pinned instructions,
attachments, retrieved history, audit offsets and deep-copy isolation retain
their existing behavior, including exceeding the soft budget when necessary.
Mutable audit records are never cached across turns.

Run `node --expose-gc scripts/benchmark-vscode-history.cjs` from the repository
root for an isolated synthetic 62-million-character fixture. An optional absolute
module path measures a previous implementation in a separate process. The local
before/after check measured 219/95 ms and 146/35 MiB peak RSS, with identical
original and retained character counts. Results vary by machine and fixture;
this optimizes client context preparation, not provider latency or model quality.

### Concurrent edit recovery

Stale file edits now show the affected path and a **Draft recovery follow-up** button in the tool result. After pausing or stopping, use it to append an unsent request to reread current contents, preserve concurrent work and adapt the edit. Review the draft and Resume. The button preserves existing draft text and never replays a write or changes permissions. Exact expected/current hashes and the native structured recovery receipt remain under **Inspect result** and in saved observations.

### Local turn-processing performance

The controller now builds one private, bounded loop-review ledger per turn and reuses it before execution. This avoids hashing the same recent tool output twice. The ledger retains hashes and receipt identifiers rather than source/output bodies. Changes to model-visible history or review metadata cannot reset it; a fresh ledger is built on the next turn so edits and follow-ups still take effect.

Verification policies are indexed by executable, literal arguments and normalized working directory. Matching a receipt no longer rebuilds every policy identity. Multiple named checks for the same invocation, latest-failure precedence and edit/follow-up freshness boundaries retain their existing behavior. Empty policies skip the command-matching pass.

Run the synthetic host-processing benchmark against the trusted preceding revision from a Git checkout:

```sh
node codingagentlib/vscode/scripts/benchmark-turn.cjs 2ef4922
```

The benchmark alternates baseline/new samples, checks result equivalence and prints median timings for 500 receipts, 24 recent source pages and a 100-command verification policy. Timings exclude provider latency, tool execution and UI rendering; they do not measure end-to-end task speed. Regression tests additionally check single-pass receipt hashing, indexed identity lookup and private-ledger integrity with a real native worker.

### Faster command-output inspection

Command and managed-script result cards now offer **Inspect stdout** and **Inspect stderr** shortcuts. Pause or stop the run first. They open retained native log pages and never rerun a command or add log bodies to model context. The host accepts only jobs recorded in the selected session.

Opening **Inspect command output** from Tools defaults to stderr for a failed job with retained stderr bytes; explicit stream choices remain authoritative. The inspector supports first, previous, next and **Last page**, plus **Go to position** (Enter also works). Positions count Unicode characters as reported by the native worker, not UTF-8 bytes or JavaScript string code units. Invalid/out-of-range positions produce a local message. Navigation is disabled while a page is loading or a run is active; inspecting old logs does not establish fresh verification.

## Plan → review → Build

Choose **Plan** in **New run mode** to investigate a change before granting editing or terminal permissions. The agent can inspect current source, repository instructions, recorded output and existing skills/workflows/project memory. It returns an implementation plan with source references, proposed stages, acceptance checks, risks and questions. A planning summary is labeled **Implementation plan · not applied**.

Plan sessions keep the selected edit and command permission values in native session state. The host applies effective permissions as disabled, filters tool definitions and blocks all tools outside its fixed read-only list before submission, including workflows, skill updates and memory writes. It repeats this check after asynchronous host review. Model-visible flags cannot disable the restriction. Planning still saves its private session/audit and may refresh derived project knowledge; it is a source-inspection mode, not an OS sandbox.

Use **Draft Build request** on a plan to append it to the composer. Existing draft text is preserved. The button switches the next new run to Build, but does not enable file edits, enable commands or start execution. Review the draft, choose permissions and select **Start new run**. The existing confirmation dialog names the mode and permissions. Build must inspect current source and verify its own changes; a past plan is not proof or automatic approval.

**Resume / send follow-up** always retains the saved session's mode. A paused Plan cannot be upgraded to Build by changing the selector or permission checkboxes. Use a separate new Build instead. The saved mode also survives extension/worker restart and is displayed beside the selector. Legacy sessions without mode metadata retain their existing Build behavior. Existing session overview and handoff export can retain the planning result for later use.

Plan mode does not run configured verification commands; these belong to an approved Build. Questions, pause/stop, step budgets, references, provider configuration and session history remain available. Deterministic native-worker, host-message, panel and Chromium tests cover source inspection, blocked mutations, resume restrictions, approval details and unsent handoff drafting.

### Faster editor context for large workspaces

Editor-context collection checks independent file paths with at most eight filesystem operations in flight and resolves each distinct path once per collection. Known dependency folders (`node_modules`, `.venv`, `venv`, `__pycache__`) are excluded before filesystem access; aliases into those folders and symlinks outside the workspace remain excluded after canonical-path checks. No filesystem cache survives a turn. Diagnostic sorting, limits, counts and omission reporting retain their existing behavior.

Reproduce the local benchmark from a Git checkout against the trusted preceding revision:

```sh
node codingagentlib/vscode/scripts/benchmark-editor-context.cjs 5355f22
```

The benchmark compares equivalent output, alternates baseline/new runs and reports median collection time for 500 source files and 500 excluded dependency files. One Node 24/Linux run measured 110.5 ms before and 20.5 ms after (5.4×). This is local collection time, excluding provider latency and tool execution; results depend on filesystem and workload. Tests cover bounded concurrency, duplicate paths and fresh symlink exclusions between collections.

### Reusing prepared provider requests on retry

Transient provider retries now reuse one encoded request payload. Attachment processing and JSON serialization run once per call, rather than once per attempt. The payload and telemetry identity stay fixed during retry backoff; each attempt receives fresh headers. The cache exists only inside that call, so a new turn or provider/model call always prepares its own current input. Cancellation/pause checks still run before preparation and before each attempt; retry budgets and provider-requested waits are unchanged. This does not replay tool actions.

Reproduce the benchmark against the trusted preceding Git revision:

```sh
node codingagentlib/vscode/scripts/benchmark-provider-retry.cjs 03eaba4
```

One Node 24/Linux run measured 48.4 ms before and 18.7 ms after (2.6×) for a 3.5 MB text/image request with three simulated attempts. The benchmark checks payload equivalence and alternates baseline/new samples. It measures local request processing only, excluding real network latency, model generation and backoff waits. Successful first-attempt requests still require normal preparation.

## Prerequisite-aware execution

The native agent now validates task plans before executing a model-proposed action: up to 30 unique tasks, one active task, known/nonduplicate prerequisites, no dependency cycles and no active/completed task with unfinished prerequisites. When any task has dependencies, every action must include `taskId` naming the ready `in_progress` task. Invalid plans produce repair feedback without executing their proposed tools. A corrected complete task list can replace invalid archived labels; the existing bounded repair loop still applies.

Example: `inspect` must become `done` before `implement` becomes `in_progress`; the next action uses `"taskId":"implement"`. Task state persists across turns and restarts and is supplied in the request's `tasks` field. Simple legacy checklists without dependencies still work without action binding. Existing history can still show warnings for older labels.

Statuses remain model claims. These structural checks do not prove that inspection, implementation or testing was adequate; native permissions, source hashes, verification receipts and completion checks remain independent requirements. The Plan → Build workflow retains its source-only restrictions.

## Native terminal failure recovery

The native worker now pauses before a fourth failed invocation with the same `run_command`/`run_script` tool and literal arguments. This complements VS Code's existing recent-window loop review: older matching failures still count after many intervening reads. Changing checks or task labels does not reset attempts. A matching successful retry with exit code zero, a successful matching file-tool edit, or an explicit user follow-up resets the relevant count. Resume alone, read operations and unknown exit codes do not.

The paused result includes `reason: repeated_terminal_failure`, the last three actual call IDs with original history offsets and unscheduled recovery guidance. The extension shows its existing no-progress recovery controls, including an unsent investigation draft. Inspect recorded errors, available retained output and current source before changing the approach. Previous attempts may have changed files; pausing does not roll those effects back. Saved audit history preserves the guard across worker restart.

The guard applies to direct model-proposed terminal actions, not provider HTTP retries or low-level host-directed tool calls. It is a deterministic repetition heuristic, not an OS sandbox or proof that a different command is appropriate. Existing permissions, action approval, source hashes and verification remain authoritative. No recovery command is run automatically.

## Current source evidence for every configured check

Each configured verification command is now checked against the current tracked source snapshot, rather than only against the latest recorded file-tool edit or follow-up. A prior lint pass does not become current because a later test command passed after changing the source. Checks with different input hashes or inputs that changed during their run are marked **stale**. Incomplete/unavailable source coverage is shown separately. Rerun affected checks after the final source change before claiming full completion; verification actions still require existing command permissions and approval.

The private completion gate evaluates native receipt bindings before handing the request to the model. Editing model-visible verification fields cannot override it. Native completion also rechecks current source to catch later drift. The UI identifies affected checks and retains the existing unsent verification draft flow. Legacy receipts without usable bindings need fresh execution; commands with no tracked source inputs retain an explicit **unbound** coverage note.

This covers the native runtime's known inspected/edited files and managed scripts, not every dependency or environment setting. It does not establish test adequacy or an atomic workspace snapshot. Archived session overviews remain historical receipt ledgers and explicitly do not recheck source. Tests use two configured checks, a command-side source change, selective re-verification and model-metadata mutation.

## SuiteDB vector and graph storage

See the [SuiteDB integration guide](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/DATABASE.md) for explicit service setup,
SDK usage, app endpoint access, agent edit permissions and native VS Code worker
configuration. Existing app document storage is not automatically migrated.

## Feature-gap fixes and review boundaries

[Feature integration guide](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/FEATURES.md) describes typed native tool discovery,
non-terminal host review denials, persistent decision vetoes and fail-closed
result judging. Build/package steps generate `src/result-judge.cjs` from the
canonical JavaScript module. See [the assessment ledger](https://github.com/BDUG/rabbithole/blob/main/specs/CODING-AGENT-GAPS.md)
for the implementation and qualification boundaries.

## Bounded role groups

The single-child `spawn_agent` tool is available by default in normal top-level
agent runs, including when no role group is configured. It creates a bounded
native child session and caps child permissions at the parent run. Consortia
Mode uses its required multi-role group tool; nested group children and
delegation beyond the supported depth do not receive either delegation tool.

Enable the multi-agent group in the top bar and configure roles in its drawer.
Saving configuration never starts work. `spawn_agents` accepts 1..16 tasks with
host-configured role IDs, goals and optional `dependsOn` task IDs. The host
enforces 1..8 active children and routes each role to its configured model using
an independent child session. Tasks cannot supply provider endpoints or secrets.
Edits and commands require task requests, role permission and parent permission;
Plan mode keeps children read-only.

For a one-run team workflow, enter `/consortia <task>`. The mode enables the
saved role group for that run and requires a `spawn_agents` group with at least
two tasks assigned to different enabled roles before the coordinator can report
completion. If fewer than two roles are enabled, enable them in the Multi-Agent
drawer first. Role instructions and model routes come from that saved
configuration; each child still has its own native session and the shared
model-call and child-step budgets. The required group runs before coordinator
workspace actions, one child at a time in the shared workspace. The host allows
at most two group attempts (one retry), persists the counter across resume, and
keeps coordinator actions gated until one group succeeds. Child agents can edit only when the parent
run, role and task all permit edits. The host disables child command execution
and rejects disabled command/process tools before native dispatch. The
coordinator may run allowlisted commands after the group under normal user
permissions; those commands are not sandboxed and may start external processes.
Child summaries remain untrusted context. The coordinator is instructed to
inspect the current workspace and run configured verification before claiming
success. The host checks group receipts and configured verification gates, but
cannot prove that the coordinator inspected every relevant file or isolate the
workspace from unrelated external processes. The mode is recorded in the session
and stays active when the session is resumed.

| Stage | Owner and handoff | Boundary |
| --- | --- | --- |
| Decompose | The selected primary persona turns the task into bounded responsibilities and assigns enabled role IDs. | The coordinator cannot override saved role IDs, models, budgets or permissions. |
| Work | A successful group runs before coordinator actions; at least two distinct configured roles run in fresh child sessions, one at a time, with role instructions/model and selected skill context. One retry is allowed after an incomplete attempt. | Children share the workspace and may edit under parent, role and task permissions. Child command execution and disabled command/process tools are host-blocked. The coordinator can run normal allowlisted commands after the group; they are not sandboxed. |
| Synthesize | The coordinator is instructed to read group receipts, inspect current files, resolve conflicts and run configured verification before reporting complete. | Child summaries are untrusted context. The host requires a successful multi-role group and enforces configured verification; it does not prove that the coordinator inspected every relevant file. |

Provider failures leave the group incomplete, and exhausted group budgets pause
the run. Stop cancels active children, while interrupted child receipts are not
replayed automatically on resume. A worktree or operating-system sandbox is
not created by this mode.

Agent Multiplexer task editing and team-plan review select roles with
descriptive checkboxes; leaving all roles unchecked uses every enabled role.
Previously selected roles that are now disabled remain visible so you can
uncheck and remove them without changing workspace configuration. The selection
is saved with the task and native flow JSON, and the task's tool
schema exposes only those roles. A removed or disabled saved role blocks launch
with an actionable error. Older tasks with no role subset retain the existing
behavior and inherit all enabled roles.

Built-in multiplexer tasks can opt into `task_board_list`, `task_board_read`, `task_board_draft`, `task_board_update`, `task_board_handoff` and `task_board_comment` in the native tool allowlist. These receipt-backed tools expose only the current workspace board; list searches task title, goal, status, owner, labels, latest message, discussion comments and pending handoff text while returning bounded summaries, latest-comment attribution and preview, handoff eligibility/reason and a board revision for the MCP-selected workspace; read returns one bounded task with prerequisite and downstream links, up to five recent attempt outcomes, inbox messages under `messages`, and discussion entries in a separate bounded `comments` field with omitted counts; the original `handoffs` fields remain as v1 aliases. Agents should inspect `latestComment` and use `task_board_read` to review the discussion before acting; comments remain untrusted context and are never silently inserted into a task run. Draft proposes a task against that revision. An agent can update only its own still-draft proposals, with the same revision check and bounded fields for title, goal, assignment, priority, labels, due date and dependencies. Stale writes, unavailable agent assignments and invalid dependencies fail closed. Plan-mode tasks cannot write. Draft content is secret-redacted before saving and attributed to the proposing task; proposals remain drafts for human review. A board handoff can target only a queued, paused built-in or failed task in the current workspace, remains pending until human acceptance and a later explicit run, and never starts work. A comment is saved as attributed discussion context, separately bounded to 20 entries per task and 2000 UTF-8 bytes per comment; oversized comments are rejected after redaction rather than silently truncated. The composer shows a live byte count and Ctrl/Command+Enter submit shortcut. Human comments wait until active task work finishes so they cannot race board writes. `task_board_read` includes the latest ten inbox messages with IDs, machine lifecycle statuses, and plain-language status meanings (including the distinction between accepted and delivered), plus up to ten attributed discussion comments; both include total and omitted counts. Comments do not consume inbox capacity. No board tool can queue or run work, change permissions or read another workspace. Task text remains untrusted context.

In extension-host mode, external MCP clients connect through **RabbitHole: Configure Agent Multiplexer MCP**. The host asks you to choose an open filesystem workspace and name the agent, then copies a `stdio` server configuration. Each client receives a separate random token stored in private extension storage; **Revoke Agent Multiplexer MCP** invalidates that client. The adapter exposes the six board tools above, reads the selected workspace board through the extension host, and attributes proposals and handoffs to the configured external identity. Agents can update only their own drafts. The board must remain open in VS Code; tool writes are rejected while a task is running. External calls cannot queue or run tasks, change permissions, or access another workspace. An MCP client's configuration contains its bearer credential: keep it in that client's protected local settings. Every MCP draft/update/handoff/comment requires a caller-stable `idempotencyKey`. A private append-only journal records the identity, operation, payload hash, receipt and outcome without storing the task goal; the VS Code command **Review Agent Multiplexer MCP Receipts** shows the latest 100 attempts, including revoked identities. Reusing the same key and payload returns the original receipt; reusing it for different input fails. Stdio framing is capped before a complete oversized line is buffered, and JSON-RPC cancellation closes the associated host bridge request. Cancellation cannot prove a write had no effect: if the host stops after a write begins but before recording completion, that key is marked uncertain and will not be replayed automatically; inspect the board before submitting a new key. Each identity supports 4,096 unique write keys, then requires a new identity. The adapter supports both handshake-era MCP clients through `2025-11-25` and the stateless `2026-07-28` era over `stdio`; modern clients use `server/discover`, per-request protocol metadata, typed results and server identity metadata. Independent-client, security and cross-platform qualification remain open.

The headless CLI can create, inspect and revoke client identities, and serve
the same six tools directly against a local board without VS Code or a native
worker:

```sh
rabbithole --workspace /path/to/project \
  --multiplexer-mcp-storage /path/to/private/mcp-storage \
  multiplexer mcp configure --agent-name "Build assistant"
```

The command asks for confirmation, saves a random bearer token in a private
client file and returns a stdio configuration using `--direct`. Copy that
configuration into the external MCP client. Use `multiplexer mcp list`,
`multiplexer mcp receipts CLIENT_ID` and `multiplexer mcp revoke CLIENT_ID` to
manage the identity; revocation deletes the token file, and subsequent board-tool
requests are rejected while receipt history remains available. The storage root can be
the extension's `storageUri` or a separate private CLI directory. The direct
adapter revalidates the token file before each board-tool request, rejects writes while a
board task is running, and uses the same validated board tools, revision checks
and idempotency journal as extension-host mode.

At the top-level multiplexer run, `request_task_status` adds a separately attributed status request to a queued, paused or failed task’s inbox. The request asks for a brief update when a human accepts it and explicitly runs the task; it does not change task status, interrupt active work or start a run. Kanban and Fleet distinguish status requests from handoffs, and accepting either remains a human action.

Agent handoff and status-request tools identify each eligible recipient by task, owner, current state and open project. Recipients with duplicate task IDs across open projects are omitted because the tool currently addresses tasks by ID; paused external CLI tasks are also omitted because they can only be retried as fresh processes.

Task inbox messages retain the sender’s stable agent identity key and bounded display name alongside the sender task. This keeps avatars and agent-team inbox counts consistent when a handoff crosses project boards or the sender task is not loaded in the current view. The roster’s message counts describe pending saved inbox state, not agent capacity.

The multiplexer header keeps Quick task, team planning, task review, worktree navigation and agent chat in view. In **Plan a team**, load a user-selected Markdown or text specification into the editable goal field with **From Spec Driven Specification**; the content limit is 20,000 characters. Planning still runs only after you explicitly start it, and generated tasks remain editable drafts until reviewed and saved. Flow/board interchange and optional external task source configuration and synchronization are grouped under **More tools** to reduce first-screen clutter while remaining keyboard accessible.

Task details show the saved verification report with each check’s reported status, reason, capture time and receipt ID. Reports are linked to a generated task-run attempt ID, so a report left from an earlier attempt is labeled as older instead of appearing current. Review cards show a compact report count and attempt label. These are saved reports, not a guarantee that the current workspace still matches the checked source; inspect receipt freshness and current changes before approval or integration.

Task details also retain the 20 most recent run attempts, with outcome, start time, executor, agent/provider/model, bounded outcome summary and available worktree branch/base commit. Human result approval and change requests are recorded against the reviewed attempt. Host recovery marks a still-running attempt interrupted; detached CLI reconciliation updates its attempt outcome from the supervisor receipt. The history is part of the local task board and is intentionally omitted from visual-flow export/import.

Task details and Kanban cards distinguish a worktree that is ready but not integrated, a branch merged with its recorded commit, and a worktree closed while keeping its branch. These states remain separate from agent completion and human result approval.

Fleet keeps the highest-priority handoff or status request visible and groups additional messages under a keyboard-accessible **More messages** disclosure. Each excerpt has sender attribution and **Accept for next run**/**Dismiss** actions. These update the selected task’s own workspace board, respect shared-board revision conflicts, require no workspace switch and never start the task. Acceptance is disabled while the recipient is running or in another non-runnable state.

Before a multiplexer task starts, the host rechecks any saved native tool
allowlist against a fresh local tool catalog. Missing or disabled tools leave
the task queued and fail before run approval or model inference. This native
tool selection does not remove the separately configured `spawn_agents`
delegation capability; delegation remains limited by the task's enabled role
selection and workspace group budgets.

Model turns (including decision/judge callbacks) and child steps share bounded
budgets. Provider retries retain their own bounded policy. Root progress remains
stable while child events carry role/session tags. Native workspace operations
are serialized to preserve file revision guards; concurrency applies to child
model calls and independent interactive processes. This is not parallel command
execution or a filesystem sandbox.

Parent completion requires fresh verification after delegated file changes.
Receipts retain native child outcomes separately from host summaries. Cancel
cleans owned child processes; incomplete receipts after restart pause as uncertain
without replay. Resume starts a new explicit budget window. The deterministic
native and real-editor tests do not establish live-model task quality.


## Completion judge settings

Set `codingagent.judgeMode` to `auto` (configured judge only), `off`, `complete`
(successful completions) or `strict` (also partial/blocked completions). Set
`codingagent.judgeModel` to a host provider override, or use `purposeModels.judge`,
which takes precedence. Explicit complete/strict can use the primary provider
when no separate override is supplied. Judge instructions and candidate evidence
use the canonical result-judge contract; a rejection requires repair or pauses.
This completion gate is distinct from the advisory parallel reviewer.

Exact artifact checks can install a VSIX into a disposable editor profile:

```sh
CODINGAGENT_TEST_VSIX=/path/to/rabbithole.vsix \
  CODINGAGENT_HOST_TEST_MODULE=database-editor-host.cjs \
  VSCODE_EXECUTABLE=/path/to/code node scripts/test-editor-host.cjs
```

The test runner loads the installed artifact files through the extension test-host
entry point and records their VSIX digest. It leaves the normal user profile alone.
Use `agent-group-editor-host.cjs` for native group receipts and concurrent role
callbacks. This does not imply complete ordinary UI or other-platform coverage.


SuiteDB graph tools also support property-bearing relationship queries (`edges`,
with filters and bounded cursors) and individual removal (`unlink`). Removal stays
under `database_write` and requires edit permission; Plan mode permits only queries.

The dedicated database editor-host check uses a disposable real loopback server
and verifies vector ranking, graph traversal, edge properties and removal through
the native worker, as well as activation and write-permission enforcement. On a
machine whose inherited Snap updater exceeds its watcher limit, the test may be
launched with `env -u SNAP -u SNAP_REVISION` before the command above; this affects
only the disposable test process and does not change system watcher limits.


## Web chat models

In VS Code User Settings, search `codingagent.webProvider` and add one or more predefined providers to **Codingagent: Web Provider**. For example, `["gemini", "claude"]` enables both. At each run or resume, RabbitHole automatically selects one enabled provider at random; a single enabled provider is used directly. The chat shows which provider was selected and the model pill keeps its name visible. The choice stays active for that run. An empty list uses the underlying transport/endpoint/model settings. Explicit role overrides remain independent. Configure Model Provider offers a checkbox picker for the primary web-provider list. Legacy single-string values remain readable; save the list to convert them. VS Code executes each model turn through a visible browser; enabling multiple providers does not broadcast requests. Saving settings never starts work.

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
RabbitHole never scrapes cookies, enters credentials automatically or calls private provider APIs; sign-in remains in the visible browser window.
The app still needs its local workspace runtime. Browser web mode requires
mosaic to be off and bypasses relay handoff/collaboration; it uses direct whole replies
rather than relay paging. Attachments appear as request data; upload originals
on the provider site when needed. Imported replies follow normal agent parsing,
identity/schema validation, tool permissions and action review. Cancellation
discards late replies. Headless SDK users supply their own model callbacks.

Example: in VS Code choose **Gemini · web (browser, no API key)** and request
an SVG edit. Sign in in the first window if needed, then close it. RabbitHole submits the
request and returns the reply with its original `sessionId` and numeric `step`.
RabbitHole extracts the current session and step response from a whole JSON reply, a JSON code fence or provider-added surrounding text. Automatic capture anchors to the submitted user message and prefers results visibly below it. If a provider reorders or virtualizes visible turns, fresh changed assistant content that follows the prompt in DOM order can still be captured, but only when it matches the active session, step and full protocol. Broad page text still needs an explicit picker selection. The native runtime validates the response before applying any allowed tool action.

Fresh schema-valid replies inside provider-origin frames are also eligible for
automatic capture, even when the frame does not repeat the submitted prompt.
Unchanged frame content is part of the pre-submit baseline, and unrelated
cross-origin frames remain excluded. If provider selectors and prompt-relative
checks miss, RabbitHole scans every visible element in the provider page and its
provider-origin frames for a complete reply with the active session ID and step.
The full response schema is still required; existing matching replies from the
pre-submit scan are rejected as stale.

With **Review response** enabled, VS Code opens the browser content picker when a
response is detected, so you can inspect and choose the valid current reply. With
the checkbox disabled, a schema-valid detected reply proceeds automatically and
the picker remains closed, including after a slow response or when no reply is
detected yet. The picker cannot be opened by the Command Palette while review is
disabled. When review is enabled, you can also run **RabbitHole: Take Web Provider
Response** during a submitted request. The picker ranks schema-valid current
responses first and shows the first schema issue for invalid content. Candidate text stays in the Quick Pick; choosing a response does
not open a text editor. Choose **Use this valid response** to return it to the
agent, save its element reference for future automatic capture, or select an
element in the provider browser or from a screenshot. **Refresh browser content** re-reads the page without
resending;
**Continue waiting automatically** dismisses the picker. Automatic completion closes
the picker. Stop and disposing the extension cancel the request. If the submitted
provider page or browser window closes, RabbitHole reports each recovery attempt,
reopens the provider page up to three times and keeps checking the existing
conversation without resending the prompt. If the provider asks for sign-in, sign
in in the reopened window and leave it open. The panel reports response scan counts
and recovery attempts. Keep the request page open while choosing; the automatic
deadline does not close it during manual recovery. Oversized/truncated content cannot be used: refresh
after the page contains a smaller response block. Selected
text follows the same JSON parsing, session checks and tool permissions as an
automatically collected reply. Generic page content is never used automatically.
This picker is a VS Code host feature; the suite HTTP bridge retains its timeout.

## Server model hosting

The Model Hosting activity-bar view has been removed. Manage local models and
input routing through the suite server's `/relay/` page. For RabbitHole provider
selection, use **Configure Model Provider** or the VS Code User Settings web-provider
dropdown. Server hosting remains optional; see the [server guide](https://github.com/BDUG/rabbithole/blob/main/server/README.md#optional-lighter-hosting-and-input-model-selection).

## One-command local relay inference

Run [`./localrelayinference.sh`](https://github.com/BDUG/rabbithole/blob/main/docs/LOCALRELAYINFERENCE.md) from the repository checkout
with this version of RabbitHole installed. It optionally backs up suite/editor keys
and settings, starts pinned CPU LFM3, and verifies 14 effective editor settings via
the private `configure` exchange. No SecretStorage export is required to adapt settings.
Existing scope overrides are updated, model-purpose/handoff bypasses cleared and
permissions preserved. The guide covers every parameter and actual VS Code screenshots.

Loopback HTTP model requests in the VS Code extension use Node HTTP directly,
bypassing Electron/global-fetch proxy routing. HTTPS requests retain the host fetch
transport. Redirects are rejected; failed POSTs never switch transports. Keep
`localrelayinference.sh` running on the extension host while using its endpoint.
Recovery advice includes allowlisted connection codes without raw network errors.

RabbitHole recognizes the relay `provider_http_error` envelope and classifies its
`providerStatus` instead of treating every wrapped HTTP 502 as transient. Upstream
HTTP 400 input/context rejections are not retried; recovery titles show the HTTP
status without exposing raw provider response bodies. The local LFM3 launcher
defaults to 261632 input tokens to accommodate editor instructions and tool schemas.

Web browser automation dismisses recognized cookie-consent banners (accepting cookies), welcome dialogs and guest-chat entry controls across all ten editor providers. It also checks consent frames and delayed overlays while waiting for replies. Only visible named controls in recognized interstitials are eligible; conversation controls are excluded. Login, MFA and CAPTCHA still require the user. Local browser fixtures establish interaction behavior, not current live-site compatibility.

Before submitting, the browser waits briefly for composer hydration. If consent
replaces the editor, it restores the full prompt before attempting submission.
Qwen's first turn in a fresh context waits for its late cookie manager and reload;
later turns reuse consent. Cancellation also interrupts browser startup and
closes a browser that finishes launching after cancellation. No submitted prompt
is automatically resent.

### Verify browser response recovery

From the repository root, run the deterministic transport and picker checks:

```bash
node --test codingagentlib/vscode/test/web-browser.test.cjs codingagentlib/vscode/test/web-response-picker.test.cjs
```

The actual Electron host fixture checks that valid replies proceed when review is
off and invoke the review callback when it is on. It uses local browser pages,
no model account and no paid requests. Deterministic picker tests separately
exercise the VS Code Quick Pick and its no-editor-preview behavior:

```bash
VSCODE_EXECUTABLE=/path/to/code/electron \
CODINGAGENT_HOST_TEST_MODULE=web-response-editor-host.cjs \
CODINGAGENT_HOST_TEST_TIMEOUT_MS=90000 \
node codingagentlib/vscode/scripts/test-editor-host.cjs
```

The host fixture checks one prompt submission per turn and confirms no response
editor opens. Browser unit fixtures exercise all ten providers, schema validation
and recovery; provider sign-in and live site compatibility remain separate from
local fixture evidence.

After submitting, the extension checks for a new provider result immediately,
then scans the full provider DOM and open shadow roots every 20 ms. It keeps
collecting at that interval while the answer streams, then waits for text
stability and generation to stop before returning it. The
extension validates candidates against the active `suite-coding-agent/v1` turn’s
`responseSchema`, including session and step identity, advertised tool names and
status/action requirements. Before and after submission it compares visible
response DOM identities and text, anchors results below the submitted prompt and
rejects unchanged historical content even if moved. The VS Code picker ranks
valid current responses first, shows the first schema issue for other blocks,
and offers Use only for a valid response. A stable new assistant reply that fails
the current schema is passed to native validation for bounded repair, so it does
not leave the browser request indefinitely waiting; no tool action runs until a
valid reply is accepted. The status changes from waiting when any stable response
is detected. Choose a listed answer/code block,
click **Select an element in
the provider browser** to hover-highlight the live page, or use **Select an element
from a screenshot** and click the result in that view. Direct selection applies the
response and stores a unique CSS selector plus origin per provider in globalState
`webResultElements`; future turns use the element automatically. **Remove saved result element** clears the hint.
Configuration ZIP editor exchange includes this state. Missing, invalid or
wrong-origin selectors fall back to built-in detection. Site layout changes may
require choosing a new element. References inside frames or shadow roots are not
saved; their content remains available for manual recovery.
# Cross-session peer mailbox

Build-mode runs expose `list_peer_sessions`, `read_peer_messages`,
`send_peer_message`, and `acknowledge_peer_message` through the native session
worker. By default, the extension and CLI list paused sessions in the current
workspace with stable session-ID cursors and pages of at most 50. VS Code can
allow up to 32 shared workspace IDs through machine-scoped
`codingagent.peerWorkspaceIds`; the CLI accepts repeatable `--peer-workspace-id`
values and reads the connection from its shared-storage configuration. These
IDs select partitions on the same configured database and do not grant database
access. Cross-workspace discovery reads session summaries only. Sending requires
an exact user confirmation naming the destination workspace and session. Delivery is stored as
an untrusted user event and never starts or resumes its recipient. Native sends
derive their default idempotency key from the stable tool-call ID; callers may
reuse an explicit key after an uncertain receipt. The portable
JavaScript, Python, and Rust SDK APIs still accept host callbacks for storage,
authorization, and delivery. Shared-session sends append a validated event page
and immutable child manifest revision; concurrent revisions are retained and
reported as uncertain or conflicting rather than overwritten. When a recipient
reloads in VS Code, or resumes in CLI with the shared connection and at least
one `--peer-workspace-id` configured, the host can merge only a peer-message-only
append to the paused local transcript.
Other divergent changes still require conflict resolution. Peer delivery and
behavioral host qualification remain open.

## Code Mode

Code Mode is an opt-in Build tool that runs bounded nested model/code steps. Enable it in VS Code with `codingagent.codeModeEnabled`; the built-in CLI accepts `--code-mode` on `run` and `resume` and checks for `--allow-command node` or `--allow-command nodejs` before opening the run. A session must also have command permission. The default local backend requires Linux Bubblewrap and runs each generated JavaScript step in a no-network boundary with the workspace as its only writable host mount. It verifies the saved session permission, current workspace, and allowlisted Node.js, and still asks for approval of each exact code step. It does not accept stdin or environment overrides. If Bubblewrap or a supported Node.js executable is unavailable, the local backend fails closed.

For a remote or otherwise custom workspace provider, set `codingagent.workspaceBackendAdapterPath` to an absolute, machine-scoped path to a trusted CommonJS module, or pass `--workspace-backend-adapter PATH` with CLI `--code-mode`. The module exports `createWorkspaceBackend({workspace,sessionId,command})` and returns a `codingagentlib/workspace-backend-v1` instance, such as one created by the JavaScript SDK helper. Each generated code step displays its backend, workspace, command and source for a separate approval; CLI approval remains interactive even with `--yes`. Adapters load only in trusted VS Code workspaces, cannot be used in Plan, command-sandbox or multi-agent runs, and execute with the host's OS privileges. Provider credentials and remote isolation remain adapter-owned and require separate qualification.

A backend cleanup failure raises a warning and is retained in the native session
audit when the worker is available. It does not turn an already completed Code
Mode step into a retryable tool failure, since the command may have produced side
effects before cleanup failed.

The default backend exposes the writable workspace and temporary directory, read-only system runtime paths, and no network; it does not mount the user's home directory. A trusted custom adapter runs with the extension/CLI host's OS privileges and owns its remote credentials and isolation. Code Mode is unavailable in Plan mode and command-sandbox runs; custom adapters also cannot be used in multi-agent runs. The loop is bounded to 10 steps, each code argument to 8,000 UTF-8 bytes and model-visible output to 12,000 bytes. If local process output reaches its capture cap, the model-visible text includes a truncation marker. Native session history retains code hashes and bounded execution receipts; model history contains a placeholder, and `read_history` is required to inspect a receipt explicitly.

## Dynamic structured output

Enable `codingagent.structuredOutputEnabled` in VS Code or pass `--structured-output` to the built-in CLI `run` or `resume` command to expose `generate_structured_output`. The tool makes nested no-tools model calls, validates the returned JSON against the shared SDK schema subset, and retries invalid results with bounded validation feedback. It is read-only and can be used in Plan or Build mode. The extension and CLI cap nested calls at 20 per run and attempts at 3 per invocation; the default CLI output limit is 64 KB.

The returned value is untrusted data. The helper does not execute, persist or authorize it. The CLI flag is independent of `--allow-commands`; use `--tool-name generate_structured_output` when restricting available tools.

## Background command tools

Build runs expose `start_background_command`, `inspect_background_command`,
`cancel_background_command`, and `reconcile_background_command` when command permission and an executable allowlist
are active. Each start displays the exact command, arguments, working directory,
and timeout for confirmation. Jobs are owned by the starting session; each
session may run four at once and the extension host or CLI process may run
sixteen total. Output is retained in bounded per-stream buffers and read by
byte offset. Cancellation terminates the process group where supported, but
does not prove that external side effects were undone. A detached per-job
supervisor keeps approved commands running across extension-host and CLI
restarts. The job state is stored in VS Code global storage or the CLI state
directory, scoped by workspace and session; final output is secret-redacted and
bounded before persistence. If the supervisor exits without a terminal receipt,
the job is reported as uncertain and blocks new jobs until the user reviews its
possible side effects and confirms reconciliation. If a surviving child process can still be identity-verified, reconciliation is refused until the user cancels it; an unverifiable child also keeps the job uncertain. Reconciliation records review only after the child is known stopped, but does not claim success or undo effects. Runs
configured with a command sandbox do not expose these host-process tools.
