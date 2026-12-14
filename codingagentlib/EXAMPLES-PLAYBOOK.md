# Coding Agent examples playbook

Each section has a runnable path, ordered steps, the expected result and the
next change to try. Commands start at the repository root unless a step says to
change directories. The default SDK examples use deterministic callbacks and do
not contact a model provider. Read the relevant example `README.md` before
turning a fixture into a live integration.

## Before you begin

1. Clone the repository and open a terminal at its root.
2. Use Python 3.10+ for Python examples, Node.js 18+ for JavaScript examples,
   and Rust/Cargo for Rust examples.
3. For Python SDK examples, either install the local package with
   `python3 -m pip install -e ./codingagentlib` or prefix commands with
   `PYTHONPATH=.`.
4. For JavaScript `LocalRuntime`, use the Python environment where the local
   `codingagentlib` package is installed. The portable JavaScript core examples
   do not need that worker.
5. For workspace examples, create an existing disposable project directory.
   Do not point a write-enabled example at a valuable workspace.

## Python examples

### `examples/embedded.py` · registered tool and generic SDK

1. Run `PYTHONPATH=. python3 codingagentlib/examples/embedded.py`.
2. Read the lifecycle events. The deterministic model requests the registered
   `greet` tool once, then completes from its observation.
3. Confirm the result says “Hello developer” and includes a call ID.
4. Change the tool schema or return value, then rerun to see where host tools
   and model callbacks meet.

This example has no workspace, API key, network call or filesystem tool.

### `examples/python_agent.py` · native Python workspace agent

1. Create a disposable directory and add a few ordinary text files.
2. Run

   ```sh
   PYTHONPATH=. python3 codingagentlib/examples/python_agent.py /absolute/path/to/project
   ```

3. Inspect the returned session status and file-list observation. The example
   only calls `list_files`; it does not edit the project.
4. Replace its `model(request)` callback with a provider adapter only after
   reviewing the Python [Agent guide](README.md#python-usage).

### `examples/dynamic_context.py` · refreshed host context

1. From the repository root, run
   `PYTHONPATH=. python3 -m codingagentlib.examples.dynamic_context`.
2. Observe the `project` context source and its revision in the request.
3. Let the registered `select_file` tool update the simulated editor state.
4. Confirm the next request contains the fresh selection and incremented
   revision. Adapt the callbacks to a real editor only if the host can enforce
   the same revision check.

### `examples/extension_pack_demo.py` · governed Python host composition

1. Confirm Git is installed; the example creates and removes its own temporary
   repository.
2. Run `PYTHONPATH=. python3 codingagentlib/examples/extension_pack_demo.py`.
3. Read the output for the completed session, checkpoint count, audit-chain
   result and usage ledger.
4. Note that the model/tool callbacks and verification are deterministic local
   fixtures. This demo does not need Docker, a model service or credentials.
5. To integrate the pack into a host, follow
   [extension_pack/README.md](extension_pack/README.md) and provide real
   verification, routing and approval callbacks explicitly.

### `examples/model_mosaic.py` · Python route selection with project memory

1. Run `PYTHONPATH=. python3 codingagentlib/examples/model_mosaic.py`.
2. Read the temporary project graph context supplied to the agent.
3. Inspect the route history printed by `model.inspect()`.
4. Change one deterministic role callback or route and rerun. No provider is
   called and the temporary project is removed automatically.

### `examples/vikingsgame-multi-agent/` · bounded flow composition

1. Create or choose a disposable existing Vikingsgame project directory; the
   example does not create game files.
2. Run

   ```sh
   PYTHONPATH=. python3 codingagentlib/examples/vikingsgame-multi-agent/run.py \
     --workspace /absolute/path/to/project
   ```

3. Inspect the empty research ledger and the prepared role prompts.
   The initial ledger is
   `codingagentlib/examples/vikingsgame-multi-agent/research_sources.json`; its
   unresolved requirements make clear that no browsing has happened yet.
4. Read the returned stub tasks and confirm the reviewer rejects promotion.
   The offline callbacks do not browse, inspect files, edit or run checks.
5. For real research or coding, replace each host callback with an approved
   provider/tool integration and provide evidence before accepting changes.

See [the Vikingsgame example guide](examples/vikingsgame-multi-agent/README.md) for
research questions and handoffs.

### `examples/corsair-hd-multi-agent/` · source-ledger flow composition

1. Create or choose a disposable Corsair HD project directory.
2. Run

   ```sh
   PYTHONPATH=. python3 codingagentlib/examples/corsair-hd-multi-agent/run.py \
     --workspace /absolute/path/to/project
   ```

3. Review the empty evidence ledger and prepared role prompts.
   Its source inventory is
   `codingagentlib/examples/corsair-hd-multi-agent/research_sources.json`; the
   empty `sources` list is not research evidence.
4. Confirm the stub blocks promotion because it has no implementation or
   verification evidence.
5. For a live host, research authoritative mechanics first, bound one
   deterministic simulation slice, then provide isolated coding, verification
   and review callbacks.

See [the Corsair example guide](examples/corsair-hd-multi-agent/README.md) for
the staged requirements and research caveats.

## JavaScript and TypeScript examples

### `examples/embedded.cjs` · registered tool and portable JavaScript SDK

1. Run `node codingagentlib/examples/embedded.cjs` with Node.js 18 or newer.
2. Read the printed lifecycle events and final result.
3. Confirm the deterministic callback calls `greet` once and returns the tool
   observation in the result.
4. Adapt the callback or tool schema; no provider credentials are needed.

### `examples/javascript-agent.cjs` · Node local runtime

1. Install the local Python SDK package in the Python environment selected by
   Node, or use the source checkout from the repository root.
2. Create a disposable project directory with a few files.
3. Run

   ```sh
   node codingagentlib/examples/javascript-agent.cjs /absolute/path/to/project
   ```

4. Confirm the result reports a completed read-only file listing and session
   ID. The example's model callback is deterministic; it does not send an API
   request.
5. Close the local runtime in your own host with `finally` as this example
   does.

### `examples/dynamic-editor.cjs` · reviewable editor proposal

1. Run `node codingagentlib/examples/dynamic-editor.cjs`.
2. Inspect the returned proposal and the `pending` queue.
3. Confirm the project remains unchanged: the tool validates and stages a
   proposal but does not apply it.
4. In a real editor host, implement the later Apply button with a
   compare-and-swap check against the proposal's expected revision.

### `examples/support-ticket.cjs` · customer support reply staging

1. Run `node codingagentlib/examples/support-ticket.cjs`.
2. Observe the agent read ticket `T-1042`, then stage a reply through the host
   callback.
3. Confirm the result says the reply is queued and `approved` is false. The
   example never sends a customer message.
4. Replace `getTicket` and `stageReply` with application callbacks. Enforce
   ticket access in `getTicket`, and make `stageReply` queue a draft for an
   authorized human rather than sending it.

### `examples/model-mosaic.cjs` · JavaScript routing and project graph

1. Run `node codingagentlib/examples/model-mosaic.cjs`.
2. Inspect the supplied graph references in the result.
3. Read the `mosaic` route history to see which role handled the request.
4. Edit the deterministic callbacks/routes to explore routing behavior. No
   provider call or external storage is used.

## Rust examples

### `rust/examples/embedded.rs` · registered tool and native Rust SDK

1. Run `cargo run --locked --manifest-path codingagentlib/rust/Cargo.toml --example embedded`.
2. Read the lifecycle event names and final JSON result.
3. Confirm the deterministic callback calls `greet` once and returns its observation.
4. Change the tool callback or model response to explore the host boundary. No provider credentials are needed.

### `rust/examples/list.rs` · native read-only file listing

1. Create an existing disposable project directory with a few files.
2. Run

   ```sh
   cargo run --locked --manifest-path codingagentlib/rust/Cargo.toml \
     --example list -- /absolute/path/to/project
   ```

3. Read the JSON result and confirm it lists files without modifying them.
4. The callback is local and deterministic; Rust runs its own native workspace
   runtime and does not start Python or Node.

### `rust/examples/dynamic_context.rs` · host context registry

1. Run
   `cargo run --locked --manifest-path codingagentlib/rust/Cargo.toml --example dynamic_context`.
2. Observe the initial editor context revision.
3. Let the registered tool refresh the host state.
4. Confirm the next model request sees the new revision. Replace the simulated
   state with an editor callback only if it can reject stale revisions.

### `rust/examples/ui.rs` · local read-only UI host

1. Create an existing disposable workspace directory.
2. Run

   ```sh
   cargo run --locked --manifest-path codingagentlib/rust/Cargo.toml \
     --example ui -- /absolute/path/to/project
   ```

3. Open the loopback URL printed by the process.
4. Try `list`, `read relative/path` or `search text`. Select only the tools you
   want in the **Tools** panel.
5. Inspect tool observations and the trace. The deterministic UI model does not
   call a provider; stop the server with Ctrl+C. Its loopback page is the
   companion `codingagentlib/rust/examples/ui.html` file.

### `rust/examples/two_views.rs` · Rust host for the shared two-view UI

1. Build the Rust example:

   ```sh
   cargo build --locked --manifest-path codingagentlib/rust/Cargo.toml \
     --example two_views
   ```

2. Start the shared host with
   `python3 codingagentlib/examples/two-views/serve.py rust`.
3. Open `http://127.0.0.1:8765` and try `svg_color purple` or
   `rich_text Welcome aboard`.
4. Inspect the SVG, rich-text panel and exported JSON trace. No provider is
   called in deterministic mode.
5. Stop the Python UI host with Ctrl+C. Rust performs SDK tool execution; Python
   serves the UI and forwards input.

## Shared two-view UI examples

The Python, JavaScript and Rust variants share one UI. Use the same ordered
steps for each runtime:

| Runtime | Example entry point | How `serve.py` starts it |
| --- | --- | --- |
| Python | `codingagentlib/examples/two-views/python.py` | Select `python` in the host command below. |
| JavaScript | `codingagentlib/examples/two-views/javascript.cjs` | Select `javascript` in the host command below. |
| Rust | `codingagentlib/rust/examples/two_views.rs` | Build `--example two_views`, then select `rust` in the host command below. |

1. Start one host from the repository root:

   ```sh
   python3 codingagentlib/examples/two-views/serve.py python
   # or: python3 codingagentlib/examples/two-views/serve.py javascript
   # or: python3 codingagentlib/examples/two-views/serve.py rust
   ```

   For Rust, build `--example two_views` first. The Python server hosts the UI
   for all variants; each selected SDK executes its own tools.
2. Open `http://127.0.0.1:8765`. Use `--port 8766` if the default port is busy.
3. Send `svg_color purple`, `rich_text Welcome` or select both actions through
   the chat.
4. Confirm the color or plain paragraph text changes. Inspect the public trace
   and use its JSON export to retain the run.
5. Stop the host with Ctrl+C. The deterministic fixture makes no AI calls.
6. To use a live OpenAI-compatible provider, configure `TWO_VIEWS_MODEL_URL`,
   `TWO_VIEWS_MODEL` and optional `TWO_VIEWS_API_KEY` in the host environment
   before starting. The host—not the browser page—holds the credential.

See [the two-view example guide](examples/two-views/README.md) for the request
contract and runtime boundaries.

### `examples/two-views/verify.py` · local HTTP integration walkthrough

1. Build the Rust two-view host once with
   `cargo build --locked --manifest-path codingagentlib/rust/Cargo.toml --example two_views`.
2. From the repository root, run
   `python3 codingagentlib/examples/two-views/verify.py`.
3. Read the per-language results. The script starts and stops loopback hosts,
   checks deterministic actions and a local fake OpenAI-compatible provider,
   and rejects a foreign-origin request.
4. Use this as a repeatable local integration check; it does not contact a live
   provider. For the interactive demo instead, use the preceding two-view steps.

`examples/two-views/index.html`, `examples/two-views/serve.py`, and the
language-specific `python.py` and `javascript.cjs` files form the shared UI
example: start it through `serve.py` as described above. `examples/flow_support.py`
is a helper imported by the flow examples, not a standalone program.

## RabbitHole VS Code and CLI examples

### Portable Agent Profile launchers

The seven profile JSON files and their launchers are separate examples. Run
each one from an interactive terminal; the launcher prompts before enabling
profile run defaults and prints the resulting workspace path.

1. Build the native CLI worker once:

   ```sh
   cd codingagentlib/vscode
   npm run build:native
   cd ../..
   ```

2. Pick the exact profile scenario below and run its launcher with a goal.
3. Answer the command-permission and edit-permission prompts. To run without
   command execution, enter `none`; the normal CLI run confirmation still
   appears.
4. Inspect the temporary workspace and saved run. Profile guidance does not
   install missing skills or grant tools.

| Profile JSON | Step 2 command | Inspect |
| --- | --- | --- |
| `vscode/examples/agent-profiles/default.agent-profile.json` | `codingagentlib/vscode/examples/agent-profiles/run-default.sh "Inspect the project structure and explain its checks."` | Baseline vocabulary, semantic stages and constraints. |
| `vscode/examples/agent-profiles/nodejs-web-game-developer.agent-profile.json` | `codingagentlib/vscode/examples/agent-profiles/run-nodejs-web-game-developer.sh "Add a pause overlay and verify keyboard controls."` | Node/game skill preferences, implementation and verification stages. |
| `vscode/examples/agent-profiles/rag-backed-nodejs-game-developer.agent-profile.json` | `codingagentlib/vscode/examples/agent-profiles/run-rag-backed-nodejs-game-developer.sh "Plan a small game feature using the available knowledge sources."` | RAG preference and explicit retrieval/acceptance steps. Configure an active RAG profile if you expect retrieval results. |
| `vscode/examples/agent-profiles/python-sdk-maintainer.agent-profile.json` | `codingagentlib/vscode/examples/agent-profiles/run-python-sdk-maintainer.sh "Review this Python API change for compatibility gaps."` | Runtime and cross-language contract guidance. |
| `vscode/examples/agent-profiles/bounded-multi-agent-flow-coordinator.agent-profile.json` | `codingagentlib/vscode/examples/agent-profiles/run-bounded-multi-agent-flow-coordinator.sh "Break this feature into tasks with evidence-based promotion gates."` | Role boundaries, handoffs, budgets and promotion criteria. |
| `vscode/examples/agent-profiles/browser-quality-engineer.agent-profile.json` | `codingagentlib/vscode/examples/agent-profiles/run-browser-quality-engineer.sh "Write a browser reproduction and acceptance plan for this UI bug."` | Browser evidence and quality-gate guidance; browser tools still need approval. |
| `vscode/examples/agent-profiles/documentation-api-migration-engineer.agent-profile.json` | `codingagentlib/vscode/examples/agent-profiles/run-documentation-api-migration-engineer.sh "Review the API changes and write a consumer migration checklist."` | Source-backed behavior claims and migration steps. |

Pass `--workspace /absolute/project` before the goal to use an existing
workspace. The shared profile launcher requires an interactive TTY; it is not
intended for unattended CI. Per-profile details and resource installation steps
are in [the Agent Profile example guide](vscode/examples/agent-profiles/README.md).

To run a profile JSON without its named wrapper, use the shared launcher. The
same confirmation and inspection steps apply:

1. Choose a profile file and the initial command allowlist.
2. Run the generic launcher with the profile filename, comma-separated command
   names, and a goal:

   ```sh
   codingagentlib/vscode/examples/agent-profiles/run-profile-example.sh \
     nodejs-web-game-developer.agent-profile.json node,npm \
     "Add a pause overlay and verify keyboard controls."
   ```

3. Answer its edit and command prompts, then review the normal CLI run
   confirmation. Use `--workspace /absolute/project` before the goal to select
   an existing project.
4. Inspect the printed temporary workspace or selected project and the saved
   session after the run.

### Complete Qdrant-backed RAG target

1. Install Docker Compose and configure the RabbitHole CLI's model provider.
2. Set `OPENAI_API_KEY` for the default embedding endpoint, or run the shell
   launcher to enter it securely when prompted.
3. From the repository root, run the shell entry point
   `codingagentlib/vscode/examples/agent-profiles/rag-backed-game-target/run-rag-target.sh`.
   It securely prompts for `OPENAI_API_KEY` when needed and forwards to
   `run-rag-target.cjs`. If the key is already in the environment, you can invoke
   the Node example directly with an optional existing workspace path:

   ```sh
   node codingagentlib/vscode/examples/agent-profiles/rag-backed-game-target/run-rag-target.cjs
   # or: node codingagentlib/vscode/examples/agent-profiles/rag-backed-game-target/run-rag-target.cjs /absolute/path/to/project
   ```

4. Review the command/edit prompts. The script starts a local Qdrant container,
   prepares its collection, saves an isolated CLI RAG profile, stages and
   indexes `codingagentlib/vscode/examples/agent-profiles/rag-backed-game-target/target-brief.md`
   and `codingagentlib/vscode/examples/agent-profiles/rag-backed-game-target/acceptance-contract.md`,
   then starts the goal-mode run.
5. Inspect the generated target workspace and Qdrant records. Embedding input
   and retrieved source content are sent to the configured model services.
6. Stop the service with:

   ```sh
   docker compose \
     -f codingagentlib/vscode/examples/agent-profiles/rag-backed-game-target/compose.yaml \
     -p rabbithole-profile-rag-example down
   ```

   Add `-v` only if you intend to delete its named data volume. The example
   guide documents the isolated profile and source-copy paths.

### Worktree setup template

1. Copy `codingagentlib/vscode/examples/worktree-setup-template.cjs` into the
   project that owns the task worktrees.
2. Add `.rabbithole/` to that project's `.gitignore` and make sure its Compose
   file reads `.rabbithole/task.env`.
3. In the Multiplexer task's **Prepared worktree setup** settings, enter an
   absolute Node executable and the copied script path as its argument.
4. Review the task ID, worktree path and setup command, then choose **Run
   setup** and approve the explicit prompt.
5. Inspect the generated database/cache identifiers and app/API ports before
   starting services. Port availability is checked during setup, not reserved.
6. If the task manages Compose services, use the task's explicit **Stop
   services** action before closing or deleting its worktree.

The template is a setup helper, not a sandbox. Its optional Compose actions run
with the current OS user's permissions and network access. See the [extension
reference](vscode/README.md#task-worktree-environment-setup-example) for the
complete environment contract.

## Reusable persona and skill examples

The Markdown files under `examples/agents/` and `examples/skills/` are inert
guidance assets, not runnable programs. To use one:

1. Inspect the exact file listed in the table.
2. Copy it into the target workspace's `.agents/agents/` or `.agents/skills/`
   directory, then review and adapt it for that repository.
3. Select it with `--agent NAME`, `--skill NAME`, a supported `@agent:` or
   `@skill:` mention, or the Agent Resources UI. The host still controls tools
   and permissions.

| Example file | Use it for |
| --- | --- |
| `examples/agents/researcher.md` | Evidence-backed research with sources and unresolved questions. |
| `examples/agents/spec-analyst.md` | Turning an ambiguous brief into a bounded slice and acceptance criteria. |
| `examples/agents/workspace-analyst.md` | Finding relevant files and symbols in a target repository. |
| `examples/agents/implementer.md` | Implementing a reviewed, bounded change in an isolated candidate. |
| `examples/agents/tester.md` | Running declared checks and reporting observed receipts. |
| `examples/agents/reviewer.md` | Reviewing the diff and evidence before promotion. |
| `examples/agents/flow-author.md` | Proposing reusable flow improvements from evidence. |
| `examples/skills/deep-internet-research/SKILL.md` | Source collection and confidence tracking. |
| `examples/skills/game-spec-triage/SKILL.md` | Game brief ambiguity triage and vertical slicing. |
| `examples/skills/project-discovery/SKILL.md` | Repository discovery before editing. |
| `examples/skills/isolated-game-implementation/SKILL.md` | Small isolated implementation tasks. |
| `examples/skills/game-verification/SKILL.md` | Reproducible checks and promotion evidence. |
| `examples/skills/multi-agent-flow-authoring/SKILL.md` | Designing bounded role flows and handoffs. |

### Agent Profile workflow resource examples

Each profile's `resources/*.md` file is a workflow instruction file. To use one:

1. Pick a profile and its matching workflow resource below.
2. Read the Markdown file, then copy it into the target project's
   `.agents/workflows/` directory using the listed filename.
3. Select the matching Agent Profile for a new Chat run. The profile points to
   this resource by ID; copying a file does not install or activate it.
4. Review the profile and resource text before sending the run. The CLI launcher
   examples load their profile guidance, but do not copy extra resource files
   into an existing project for you.

   The copy command shape is:

   ```sh
   mkdir -p /absolute/path/to/project/.agents/workflows
   cp codingagentlib/vscode/examples/agent-profiles/resources/RESOURCE.md \
     /absolute/path/to/project/.agents/workflows/DESTINATION.md
   ```

| Resource example | Matching profile | Destination filename |
| --- | --- | --- |
| `vscode/examples/agent-profiles/resources/nodejs-web-game-vertical-slice.md` | Node.js web game developer | `nodejs-web-game-vertical-slice.md` |
| `vscode/examples/agent-profiles/resources/rag-grounded-game-feature.md` | RAG-backed Node.js game developer | `rag-grounded-game-feature.md` |
| `vscode/examples/agent-profiles/resources/python-sdk-maintenance.md` | Python SDK maintainer | `python-sdk-maintenance.md` |
| `vscode/examples/agent-profiles/resources/bounded-multi-agent-feature-plan.md` | Bounded multi-agent flow coordinator | `bounded-multi-agent-feature-plan.md` |
| `vscode/examples/agent-profiles/resources/browser-quality-gate.md` | Browser quality engineer | `browser-quality-gate.md` |
| `vscode/examples/agent-profiles/resources/api-documentation-migration.md` | Documentation/API migration engineer | `api-documentation-migration.md` |

## Related guides

- [SDK integration HOWTO](README.md#howto)
- [VS Code extension and CLI playbook](vscode/PLAYBOOK.md)
- [VS Code Agent Profile examples](vscode/examples/agent-profiles/README.md)
- [Coding Agent book](../docs/coding-agent-book/README.md)
- [SDK complete source index](README.md#complete-source-file-index)
