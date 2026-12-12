<p align="center">
  <img src="assets/agentic-desktop-suite.svg" alt="TLAL OS — Agentic Desktop Tool Suite, featuring the TLAL OS mascot" width="920">
</p>

# Coding Agent Platform · RabbitHole, Agent Multiplexer, SDKs & Apps

The 20 browser app sources now live at the repository root in
[BDUG/jitapps](https://github.com/BDUG/jitapps). Clone Jitapps with
`--recurse-submodules` to get this repository as its `rabbithole/` runtime
dependency. Integrated checks in this repository check Jitapps out under
`webapps/` so existing suite paths remain available to the test harness.

TLAL OS is a local-first coding-agent platform built around **RabbitHole**, the
**Agent Multiplexer**, multi-language SDKs, and 20 example apps.

## Start here

| To... | Start with... |
| --- | --- |
| Use the coding agent in VS Code | [Setup guide](docs/VSCODEGETSTARTED.md) · [extension guide](codingagentlib/vscode/README.md) |
| Walk through RabbitHole features with screenshots | [RabbitHole feature playbook](codingagentlib/vscode/PLAYBOOK.md) |
| Run the headless coding-agent CLI | [CLI quick start](#headless-cli) |
| Try the browser coding agent | [codeiX guide](https://github.com/BDUG/jitapps/tree/main/codeiX) |
| Plan and track agent tasks | [muxiX guide](https://github.com/BDUG/jitapps/tree/main/muxiX) or the VS Code Agent Multiplexer |
| Build an agent with an SDK | [SDK overview](#coding-agent-sdks--python-javascripttypescript-rust) |
| Follow an SDK or extension example | [Examples playbook](codingagentlib/EXAMPLES-PLAYBOOK.md) |
| Launch the 20 browser apps | [Suite quick start](#get-started-with-the-exemplary-suite) |

## RabbitHole & Agent Multiplexer

RabbitHole for VS Code uses a bundled native Rust worker and does not require Python. It connects to the local suite relay by default, with direct OpenAI-compatible providers also supported. Review run approvals, inspect the trace, and resume saved sessions in VS Code. The bundled Agent Multiplexer provides a project Board, a cross-project Fleet, and an Attention needed inbox.

RabbitHole also has an opt-in shared database mode for session storage and
collaboration across VS Code installs. It supports **Qdrant, Weaviate,
OpenSearch, and Elasticsearch**; session snapshots are checkpointed around
model work and completed tool actions. Shared storage is an implementation
preview, and multi-install write safety is not production-qualified. See the
[shared database guide](codingagentlib/vscode/README.md#shared-database-for-rabbithole-and-the-agent-multiplexer)
and [database qualification spec](specs/REMOTE-WORKSPACE-STORE-SPEC.md) for
setup and limitations.

### RabbitHole Coding Agent in VS Code

This local demonstration session shows the RabbitHole extension reviewing a source file, recording the file read in its trace, and returning a summary.

[![RabbitHole Coding Agent running in VS Code](assets/screenshots/rabbithole-coding-agent.png)](assets/screenshots/rabbithole-coding-agent.png)

### Agent Multiplexer in VS Code

| VS Code extension · Board | VS Code extension · Fleet | VS Code extension · Attention needed |
| --- | --- | --- |
| [![RabbitHole VS Code Agent Multiplexer board](assets/screenshots/agent-multiplexer-board.png)](assets/screenshots/agent-multiplexer-board.png) | [![RabbitHole VS Code Agent Multiplexer Fleet](assets/screenshots/agent-multiplexer-fleet.png)](assets/screenshots/agent-multiplexer-fleet.png) | [![RabbitHole VS Code Agent Multiplexer attention inbox](assets/screenshots/agent-multiplexer-attention.png)](assets/screenshots/agent-multiplexer-attention.png) |

### Agent Multiplexer views and concept diagram

**Fleet** shows tasks across projects. **Attention needed** collects tasks waiting for an answer, review, or decision. A project's **Board** shows its tasks in Kanban, Queue, or Flow views. See [Agent Multiplexer concepts](docs/MULTIPLEXER.md) for details.

The diagram is an SVG conceptual model that can be opened in diagrams.net:

![Agent Multiplexer conceptual draw.io diagram](assets/MULTIPLEXER.drawio.svg)

### Agent evaluation suites

Build reusable task suites in the Agent Multiplexer Evals tab. Each case runs as
a normal task from a pinned commit in its own worktree, and a case passes only
when its declared checks have current passing receipts. Review the [Evals
walkthrough](codingagentlib/vscode/PLAYBOOK.md#15-agent-evaluations) for setup,
editing, running and inspecting results.

[![Agent Multiplexer Evals tab with a saved suite](codingagentlib/vscode/media/playbook/agent-evaluations.png)](codingagentlib/vscode/media/playbook/agent-evaluations.png)

[Coding Agent](#vscode-extension--rabbithole) · [Agent Multiplexer](https://github.com/BDUG/jitapps/tree/main/muxiX) · [SDKs](#coding-agent-sdks--python-javascripttypescript-rust) · [Research & RAG](#internet-research--rag-module) · [Apps](#exemplary-implementations--the-20-local-first-apps) · [Build & Verify](#build-and-verification) · [Documentation book](docs/BOOK.md) · [Specs](specs/README.md)

## Repository map

| Path | Purpose |
| --- | --- |
| `codingagentlib/` | Python, JavaScript/TypeScript and Rust SDKs, CLI, examples and RabbitHole VS Code extension. |
| `shared-suite/`, `shared-ai/`, `shared-agent/` | Shared browser app shell, AI interfaces and coding-agent UI/integration. |
| `server/` | Local Python server and relay used by the browser suite and optional integrations. |
| `mcp-server/` | Rust stdio MCP servers for Jira and other task trackers plus read-only GitHub/GitLab code-host tools; [vendor MCP connection guide](mcp-server/integrations/README.md). |
| `BDUG/jitapps` root | The 20 standalone suite applications. Each app has its own README. |
| `desktop-tauri/` | Optional Tauri 2 shell and packaged server sidecar. |
| `docs/`, `specs/` | [Documentation book](docs/BOOK.md), build/configuration chapters, SDK references, specifications and observed status reports. |

The browser apps can run from the local server without installing the desktop shell. RabbitHole is also distributed as a separate VS Code extension with its own native worker.

---

## Project disclosure and license

This is a personal hobby project for learning, experimentation and enjoyment to validate the following [hypothesis](https://medium.com/@dirk.bangel/just-in-time-app-afterthought-d6b7a402ff91). It is not developed for commercial purposes or offered as a commercial product.

The [MIT License](LICENSE) permits commercial use. The disclosure describes the project’s development purpose and adds no restrictions to that license. Bundled dependencies and skill documents retain their respective licenses. Feature coverage and file fidelity vary by app and format.

---

## VS Code Extension · RabbitHole

The **[RabbitHole VS Code extension](codingagentlib/vscode/README.md)** packages the native Rust worker (`codingagent-worker`) directly into a `.vsix` bundle. No Python runtime or suite server is needed.

For graphical relay setup, run `./rabbithole-config.sh` (also the default for
`./configrabbithole.sh`). This standalone TargetBuilder-style wizard provides
stepwise configuration and provider/relay connection tests; VS Code is optional
until applying editor settings. See the [configuration guide](docs/CONFIGRABBITHOLE.md)
for requirements and terminal compatibility.

New to the extension? Follow [RabbitHole for VS Code: get started](docs/VSCODEGETSTARTED.md)
for installation and provider setup. Use the graphical configuration wizard
for relay files, model profiles, connection checks, optional local inference,
and configuration backup/restore. The wizard can also be launched without a
graphical session with `./configrabbithole.sh --cli`.

For guided feature workflows and screenshots, use the [RabbitHole feature playbook](codingagentlib/vscode/PLAYBOOK.md).
For SDK and extension examples, use the [examples playbook](codingagentlib/EXAMPLES-PLAYBOOK.md).

### Headless CLI

Build the native worker once, then start a run from the project directory:

```sh
cd codingagentlib/vscode
npm run build:native
node src/cli.cjs --workspace /path/to/project run --goal "Explain the current test failures"
```

The CLI uses the local suite relay by default. Runs start with edits and
commands disabled; use `--allow-edits` to permit edits, and add
`--allow-commands --allow-command git` to allow a specific command. For a
read-only plan, use `--mode plan` or start the goal with `/plan`. List saved
runs with `sessions` and continue one with `resume SESSION_ID --follow-up TEXT`.
Run `npm run cli -- --help` for the short command index, `--help=profiles` for
Agent Profile commands, `--help=run` for session commands, or `--help=all` for
the full option reference. Follow the
[headless CLI playbook](codingagentlib/vscode/PLAYBOOK.md#10-headless-cli) for
a guided run, and see the [CLI reference](codingagentlib/vscode/README.md#headless-cli)
for provider setup and details.

#### Example: Caribbean pirate game

This example asks the agent to create a playable Node.js browser game with
sailing and ship-to-ship combat. It allows workspace edits and the `node`
executable for syntax checks; review the run and command permissions when
prompted. After building the worker, run this from `codingagentlib/vscode`:

```sh
node src/cli.cjs \
  --workspace /path/to/project \
  --allow-edits \
  --allow-commands --allow-command node \
  run --goal "Build a playable Node.js web game about Caribbean pirates.
Use Node.js built-in http, Canvas, and plain HTML, CSS, and JavaScript. Add no
external dependencies or remote assets. Create package.json with a start
script, server.js, and public/index.html, public/style.css, and public/game.js.
Make a polished, responsive, top-down sailing game across a Caribbean map with
islands, waves, and wind that affects sailing speed. Let the player steer with
WASD or arrow keys; Q fires the port cannons and E fires the starboard cannons.
Battle enemy ships that maneuver and shoot back. Add health, cannon cooldown,
collision and damage, treasure pickups, repair points, win and loss states, a
restart button, and an on-screen controls guide. Draw the ships and world in
Canvas or CSS. Check JavaScript syntax with node --check and explain how to
launch the game."
```

### Highlights

- **Direct Provider or Optional Relay**: Connect to any OpenAI-compatible endpoint (API keys stored in VS Code `SecretStorage`) or an existing local suite relay.
- **Plan / Build Execution Modes**: `plan` mode restricts the agent to read-only inspection (`read_file`, `code_symbols`, `web_search`, `rag_search`, etc.); `build` mode enables approved edits and commands.
- **Resource Browser (`⊞`)**: Inspect **Memory**, **Skills**, **Agents**, **Tools**, and **Workflows** in a tabbed drawer, search across items, **disable/enable per session**, set the active session agent persona, and **edit instructions/memory inline** per session.
- **Context Compression (`⊟`)**: One-click history compaction (`HistoryContext`) with live event/character budget tracking and exact `read_history` retrieval offsets.
- **Multimodal & Document Attachments**: Attach text/code files, `.pptx`, `.docx`, `.xlsx`, `.pdf`, `.svg`, and `.png`/`.jpeg` images directly to chat; office/PDF/SVG files are extracted to text for model processing while images are sent as native media parts.
- **Default `nodejs` & `python3` Tools**: Execute inline snippets (`code`) or workspace scripts (`path`) under `allowCommands` and `allowedCommands` guardrails.
- **Research & RAG Configuration**: Use the sibling **RAG Integrations** Activity Bar view to activate one of ten providers, manage remote records, adapt and upsert staged source content, and export JSONL. The agent's `rag_search` remains query-only; profiles and credentials stay separate from the Agent Multiplexer.
- **Isolated task worktrees**: Prepare tasks from local HEAD, the origin default branch, or a GitHub-compatible pull request head; inspect diffs, browse task files, and selectively apply reviewed hunks or merge a task branch.
- **Task orchestration and integrations**: Configure dependencies, reusable task templates, team plans, built-in or external CLI agents, and optional MCP clients for drafting and updating tasks. Queue and run actions remain explicitly reviewed.
- **Guardrails & Lifecycle**: Per-action terminal review (`codingagent.commandReview`), verification command binding, LoopGuard, workspace snapshots with rollback, `spawn_agent` subagents, `decisionMode` (`auto` / `assist` / `gate`), model handoff (`shadow` / `auto`), and exportable result ZIPs.

### Build & Package VSIX

```sh
./build.sh vscode --install-deps   # omit --install-deps after first run
# Output: dist/vscode/codingagentlib-<target>-<version>.vsix
```

See [codingagentlib/vscode/README.md](codingagentlib/vscode/README.md) for all commands, settings, and architecture details.

---

## Coding Agent SDKs · Python, JavaScript/TypeScript, Rust

[`codingagentlib/`](codingagentlib/README.md) provides related, protocol-driven coding-agent runtimes in three languages. Shared concepts and selected protocols are documented across the SDKs; optional features and host integrations differ by language and runtime:

| SDK | Package / Crate | Runtime & Highlights | Guide |
| --- | --- | --- | --- |
| **Python** | `codingagentlib` (`python3 -m pip install ./codingagentlib`) | Workspace `Runtime`, `Agent`, `ReactAgent`, beyond-ReAct orchestrators, managed Python environments/scripts, memory architectures, research and optional protocols | [Python & HOWTO](codingagentlib/README.md#howto) |
| **JavaScript / TypeScript** | `codingagentlib` (CommonJS and browser scripts) | Portable agent core, optional `LocalRuntime` adapter and integrations; browser scripts and Node modules have distinct entry points | [JS/TS Reference](codingagentlib/README.md#howto) |
| **Native Rust** | `codingagentlib` (`codingagentlib/rust/Cargo.toml`) | Independent native runtime, portable core, and selected research, orchestration and protocol integrations without Python/Node dependency | [Rust Crate](codingagentlib/rust/README.md) |

### Core SDK Capabilities

- **ReAct & Beyond-ReAct Orchestrators**: `ReactAgent`, `TreeSearchAgent`, `CodeActAgent` / `CodeActREPL`, `AgentlessPipeline`, `StateGraph`, `PlannerExecutorAgent`, `HybridPlanReflexionAgent`, `MultiAgentOrchestrator`, and `ReflexionLoop`.
- **Default Tools & Dynamic Tool Creation**:
  - Workspace & code intelligence: `read_file`, `read_files`, `parallel_read`, `apply_edits`, `apply_patch`, `code_symbols`, `code_definition`, `code_references`, `code_diagnostics`, `git_status`/`git_diff`/`git_log`.
  - Execution & custom tools: default `nodejs` and `python3` tools, `run_command`, `run_script`, `start_process`/`write_stdin`/`stop_process`, and dynamic reusable tools (`tool_save`, `tool_list`, `tool_read`, `tool_run`, `python_tool_save`, `workflow_save`).
- **Layered & Graph Memory**: `MemoryManager`, `StructMemStore`, `EggentEpisodicGraph`, `AMemNetwork`, `MagmaMultiGraph`, `GamMemoryEngine`, and `ProjectKnowledge` ontology/dependency graphs.
- **Managed Python work**: The Python SDK can create managed virtual environments, run inline or reusable scripts with declared dependencies, and retain searchable scripts and structured artifacts.
- **Portable conversation archives**: The JavaScript, Python and Rust SDKs share the versioned Wisper format, migrate legacy suite-chat archives, and export session events as inert reference history. See the [Wisper contract](specs/WISPER-SPEC.md) and [SDK API](codingagentlib/SDK.md#wisper-conversation-archives).
- **Model Routing & Supervision**: `decisionMode` (`auto` / `assist` / `gate`), `ModelHandoff`, `create_model_mosaic`, and `independentReview`.
- **Interoperability & Telemetry**: MCP stdio/HTTP clients and servers, A2A delegation, ACP / SSE / AG-UI streaming, and OpenTelemetry GenAI tracing.

### Project-Level Multi-Agent Flow Guidance

Future multi-agent flow work is guided by the repository [Flow Architect](.agents/agents/flow-architect.md) and [Flow Auditor](.agents/agents/flow-auditor.md) profiles, with the [flow creation skill](.agents/skills/multi-agent-flow-creation/SKILL.md) and [flow review skill](.agents/skills/multi-agent-flow-review/SKILL.md). Root `AGENTS.md` points flow authors to these assets; they guide host-launched agents and do not start agents or grant permissions. Game-oriented reusable personas and skill examples live under [`codingagentlib/examples/agents/`](codingagentlib/examples/agents/) and [`codingagentlib/examples/skills/`](codingagentlib/examples/skills/).

### Quickstart

```sh
# Python SDK & CLI
python3 -m pip install ./codingagentlib
python3 -m codingagentlib --workspace /absolute/path/to/workspace

# Native Rust SDK (no Python required)
cargo test --locked --manifest-path codingagentlib/rust/Cargo.toml

# Build distributable SDK packages
./build.sh sdks --install-deps
```

### Embedded Two-View SDK Example (`EmbeddedAgent`)

The [two-views example](codingagentlib/examples/two-views/README.md) runs a shared browser UI backed interchangeably by `EmbeddedAgent` in **Python**, **JavaScript/TypeScript**, or **Native Rust**:

```sh
python3 codingagentlib/examples/two-views/serve.py python      # or: javascript | rust
```

Open **http://127.0.0.1:8765** (set `TWO_VIEWS_MODEL_URL`, `TWO_VIEWS_MODEL`, and optional `TWO_VIEWS_API_KEY` for live OpenAI-compatible models; deterministic fixture mode works offline).

---

## Internet Research & RAG Module

All three SDKs and the VS Code extension include an isolated **Research Module** designed to keep raw web/database payloads out of the primary coding context window:

- **`web_search` & `web_fetch`**: SSRF-guarded (`ERR_BLOCKED_URL` on loopback/private/link-local/cloud metadata IPs and non-HTTPS schemes, max 3 validated redirects), clean HTML-to-Markdown/code/text extraction, and BM25 heading-chunked `focus_truncate` (`max_chars` up to 25,000).
- **`rag_search` (State-of-the-Art RAG Backends)**: Optional querying of **Qdrant**, **Pinecone**, **Weaviate**, **Chroma**, **Milvus**, **pgvector**, **Elasticsearch**, **OpenSearch**, **LanceDB**, **FAISS**, and **custom** HTTP endpoints in `hybrid`, `dense`, `sparse`, or `rerank` mode, with optional `/v1/embeddings` query vector resolution.
- **VS Code RAG Integrations view**: The host separately provides user-approved provider record CRUD and chunk upserts; these mutations are not exposed as agent tools. See the [provider content management guide](codingagentlib/vscode/README.md#rag-integrations-view) for native REST and gateway requirements.
- **Context Firewall (`summarize_research` & `run_research`)**: Wraps retrieved chunks in `<untrusted_web_content>` / `<untrusted_rag_content>` delimiters, filters prompt-injection directives, enforces hard `max_tool_calls` budgets (`partial_budget_exhausted`), and distills 1–5 sources into a typed `ResearchBrief`.

---

## Exemplary Implementations · The 20 Local-First Apps

This repository also ships **20 local-first single-page apps (`TLAL OS`)** as exemplary end-to-end applications built around the Coding Agent SDK, shared AI chat (`shared-ai/`), shared workspace/virtual disk (`shared-suite/`), and the local Python relay (`server/`).

### Get Started with the Exemplary Suite

```sh
git clone https://github.com/BDUG/jitapps.git
cd jitapps
python3 server/server.py
```

Open **http://127.0.0.1:8000/** for the desktop launcher and **http://127.0.0.1:8000/relay** to configure AI providers.

The server and relay run locally; configure a provider in `/relay` before using
features that send requests to an AI service. The suite can be explored without
the optional Tauri package. See the [server guide](server/README.md) for relay
configuration and operation details.

The launcher catalog can be searched by app name, category, or description and
filtered by category, including **Your apps** for locally installed custom
tools. Custom app cards include a settings action; clearing a search resets
both the query and category filter.

### Shared workspace features

The apps share a browser-local workspace layer in addition to their individual
editors:

- **Virtual disk**: Move supported files between apps, preserve folder trees,
  and back up or restore the complete disk with a versioned ZIP. Storage is
  local to the browser profile and origin; it does not sync through the relay.
- **Workspace tools**: Open the Ctrl/Cmd+K command palette for recovery points,
  portable project backups, reviewed find-and-replace, document preflight,
  selective change review, successive-review comparison, field-aware
  inventories, and portable offline review reports.
- **Cross-app work**: Use shared notes and task lists, review findings, reusable
  templates and native catalogues, and portable worklists. The Content hub
  publishes searchable app snapshots and supports reviewed integration into
  another app.
- **Custom apps and sharing**: Install sandboxed project apps from codeiX, or
  transfer files between computers with the magic-wormhole flow.

See the [shared suite guide](shared-suite/README.md) for storage boundaries,
import/export formats and feature-specific limits. Shared AI chat also supports
reviewed proposals with Undo, structured task briefs, reusable prompt workflows,
attachments, and handing a task to the coding agent; see the
[shared AI guide](shared-ai/README.md).

The local server includes more than the model relay: it provides a local
SuiteDB document/vector/graph API, optional model hosting and local inference
management, and a Rust MCP task tracker bridge for the VS Code Agent Multiplexer. These services
are separate from the browser virtual disk and from RabbitHole's optional shared
session database. See the [server guide](server/README.md) for setup and
qualification details.

| App | Open | Main capabilities |
| --- | --- | --- |
| **[codeiX](https://github.com/BDUG/jitapps/tree/main/codeiX)** | [/webapps/codeiX/](webapps/codeiX/) | Project files, code search/editing, local-workspace integration, coding-agent execution (`nodejs`, `python3`, `run_command`), and source/Tauri 2 ZIP export. |
| **[shelliX](https://github.com/BDUG/jitapps/tree/main/shelliX)** | [/webapps/shelliX/](webapps/shelliX/) | Goal-driven AI shell with allowlisted server commands, retained stdout/stderr, history search, and saved sessions. |
| **[automatextiX](https://github.com/BDUG/jitapps/tree/main/automatextiX)** | [/webapps/automatextiX/](webapps/automatextiX/) | Visual workflow canvas connecting transforms, AI calls, durable bounded Coding Agent tasks, virtual-disk files, web requests, and allowed local commands. |
| **[reportiX](https://github.com/BDUG/jitapps/tree/main/reportiX)** | [/webapps/reportiX/](webapps/reportiX/) | Source discovery, public-page crawling, source libraries, cited comparison reports, and SVG charts. |
| **[mergiX](https://github.com/BDUG/jitapps/tree/main/mergiX)** | [/webapps/mergiX/](webapps/mergiX/) | Compare text/binary files and folders, review line hunks, three-way merge, and semantic AI merge proposals. |
| **[cncfiX](https://github.com/BDUG/jitapps/tree/main/cncfiX)** | [/webapps/cncfiX/](webapps/cncfiX/) | CNCF landscape diagram builder with categories, maturity levels, catalog, and SVG/PNG/YAML/JSON export. |
| **[markiX](https://github.com/BDUG/jitapps/tree/main/markiX)** | [/webapps/markiX/](webapps/markiX/) | Visual and source editing for Markdown and reStructuredText with outline, templates, and MD/RST/HTML export. |
| **[formiX](https://github.com/BDUG/jitapps/tree/main/formiX)** | [/webapps/formiX/](webapps/formiX/) | Formula notebooks with live LaTeX previews, templates, symbols, and SVG/LaTeX/JSON export. |
| **[colabriX](https://github.com/BDUG/jitapps/tree/main/colabriX)** | [/webapps/colabriX/](webapps/colabriX/) | Collaborative whiteboards with notes, shapes, connectors, frames, voting, timers, and magic-wormhole sharing. |
| **[designiX](https://github.com/BDUG/jitapps/tree/main/designiX)** | [/webapps/designiX/](webapps/designiX/) | Multi-page graphic design with templates, brand kits, layers, and SVG/PNG/WebP/PDF export. |
| **[graphiX](https://github.com/BDUG/jitapps/tree/main/graphiX)** | [/webapps/graphiX/](webapps/graphiX/) | Editable SVG shapes, paths, text, groups, layers, and SVG/PNG export. |
| **[photiX](https://github.com/BDUG/jitapps/tree/main/photiX)** | [/webapps/photiX/](webapps/photiX/) | Raster-image effects, selections, and generative fill/expansion/editing via OpenAI-compatible image endpoints. |
| **[sketchiX](https://github.com/BDUG/jitapps/tree/main/sketchiX)** | [/webapps/sketchiX/](webapps/sketchiX/) | Connected diagrams, UML/SysML/GSN modes, and draw.io/SVG/PlantUML/PPTX/VSDX interchange. |
| **[mindiX](https://github.com/BDUG/jitapps/tree/main/mindiX)** | [/webapps/mindiX/](webapps/mindiX/) | Hierarchical mind maps with notes, task metadata, and JSON/draw.io/SVG/PPTX export. |
| **[projectiX](https://github.com/BDUG/jitapps/tree/main/projectiX)** | [/webapps/projectiX/](webapps/projectiX/) | Tasks, milestones, dependencies, resources, Gantt scheduling, and MS Project XML/XLSX/SVG export. |
| **[textiX](https://github.com/BDUG/jitapps/tree/main/textiX)** | [/webapps/textiX/](webapps/textiX/) | Rich text documents with headings, tables, embedded snapshots, and DOCX/PDF/HTML/Markdown interchange. |
| **[presentiX](https://github.com/BDUG/jitapps/tree/main/presentiX)** | [/webapps/presentiX/](webapps/presentiX/) | Slide decks with speaker notes, presentation mode, and PPTX interchange. |
| **[sheetiX](https://github.com/BDUG/jitapps/tree/main/sheetiX)** | [/webapps/sheetiX/](webapps/sheetiX/) | Spreadsheets with formulas, multiple sheets, sorting, and XLSX/CSV/JSON interchange. |
| **[vidiX](https://github.com/BDUG/jitapps/tree/main/vidiX)** | [/webapps/vidiX/](webapps/vidiX/) | Layered timelines, clips, drawing frames, motion presets, and animated GIF/SVG/video export. |
| **[muxiX](https://github.com/BDUG/jitapps/tree/main/muxiX)** | [/webapps/muxiX/](webapps/muxiX/) | Configure and review durable Coding Agent tasks with bounded DAG execution and VS Code board interchange. |

### Application screenshots

[![TLAL OS desktop application launcher](assets/screenshots/desktop.png)](assets/screenshots/desktop.png)

| | |
| --- | --- |
| **[codeiX](https://github.com/BDUG/jitapps/tree/main/codeiX)**<br>[![codeiX workspace](assets/screenshots/codeiX.png)](assets/screenshots/codeiX.png) | **[shelliX](https://github.com/BDUG/jitapps/tree/main/shelliX)**<br>[![shelliX AI shell](assets/screenshots/shelliX.png)](assets/screenshots/shelliX.png) |
| | **[graphiX](https://github.com/BDUG/jitapps/tree/main/graphiX)**<br>[![graphiX workspace](assets/screenshots/graphiX.png)](assets/screenshots/graphiX.png) |
| **[colabriX](https://github.com/BDUG/jitapps/tree/main/colabriX)**<br>[![colabriX whiteboard](assets/screenshots/colabriX.png)](assets/screenshots/colabriX.png) | **[designiX](https://github.com/BDUG/jitapps/tree/main/designiX)**<br>[![designiX workspace](assets/screenshots/designiX.png)](assets/screenshots/designiX.png) |
| **[photiX](https://github.com/BDUG/jitapps/tree/main/photiX)**<br>[![photiX workspace](assets/screenshots/photiX.png)](assets/screenshots/photiX.png) | **[sketchiX](https://github.com/BDUG/jitapps/tree/main/sketchiX)**<br>[![sketchiX workspace](assets/screenshots/sketchiX.png)](assets/screenshots/sketchiX.png) |
| **[mindiX](https://github.com/BDUG/jitapps/tree/main/mindiX)**<br>[![mindiX workspace](assets/screenshots/mindiX.png)](assets/screenshots/mindiX.png) | **[projectiX](https://github.com/BDUG/jitapps/tree/main/projectiX)**<br>[![projectiX workspace](assets/screenshots/projectiX.png)](assets/screenshots/projectiX.png) |
| **[textiX](https://github.com/BDUG/jitapps/tree/main/textiX)**<br>[![textiX workspace](assets/screenshots/textiX.png)](assets/screenshots/textiX.png) | **[presentiX](https://github.com/BDUG/jitapps/tree/main/presentiX)**<br>[![presentiX workspace](assets/screenshots/presentiX.png)](assets/screenshots/presentiX.png) |
| **[sheetiX](https://github.com/BDUG/jitapps/tree/main/sheetiX)**<br>[![sheetiX workspace](assets/screenshots/sheetiX.png)](assets/screenshots/sheetiX.png) | **[vidiX](https://github.com/BDUG/jitapps/tree/main/vidiX)**<br>[![vidiX workspace](assets/screenshots/vidiX.png)](assets/screenshots/vidiX.png) |
| | **[automatextiX](https://github.com/BDUG/jitapps/tree/main/automatextiX)**<br>[![automatextiX workspace](assets/screenshots/automatextiX.png)](assets/screenshots/automatextiX.png) |
| **[reportiX](https://github.com/BDUG/jitapps/tree/main/reportiX)**<br>[![reportiX workspace](assets/screenshots/reportiX.png)](assets/screenshots/reportiX.png) | **[markiX](https://github.com/BDUG/jitapps/tree/main/markiX)**<br>[![markiX markup studio](assets/screenshots/markiX.png)](assets/screenshots/markiX.png) |
| **[formiX](https://github.com/BDUG/jitapps/tree/main/formiX)**<br>[![formiX formula studio](assets/screenshots/formiX.png)](assets/screenshots/formiX.png) | **[cncfiX](https://github.com/BDUG/jitapps/tree/main/cncfiX)**<br>[![cncfiX CNCF landscape studio](assets/screenshots/cncfiX.png)](assets/screenshots/cncfiX.png) |
| **[mergiX](https://github.com/BDUG/jitapps/tree/main/mergiX)**<br>[![mergiX compare and merge](assets/screenshots/mergiX.png)](assets/screenshots/mergiX.png) | |
### Optional Tauri 2 Desktop

Package the desktop launcher, all 20 exemplary apps, and a frozen Python server sidecar with [`desktop-tauri/`](desktop-tauri/README.md):

```sh
./build.sh desktop --install-deps
```

---

## Build and Verification

```sh
# Build & test VS Code extension (.vsix in dist/vscode/)
./build.sh vscode

# Build Python & JS/TS SDK packages (dist/)
./build.sh sdks

# Rust SDK (portable core & full native runtime)
cargo test --locked --no-default-features --manifest-path codingagentlib/rust/Cargo.toml --test core --test beyond_react
cargo test --locked --manifest-path codingagentlib/rust/Cargo.toml --lib --test native

# Python SDK & server tests
python3 -m unittest discover -s codingagentlib -t . -p 'test_*.py'
python3 -m unittest discover -s server -t . -p '*_test.py'

# JavaScript SDK & Suite checks
node --test codingagentlib/javascript/internet-research-test.cjs
node codingagentlib/javascript/core-test.cjs
node scripts/verify-suite.cjs

# Configuration archive and integration inventory
node scripts/verify-configmanager.cjs
```

`verify-suite.cjs` also checks that the VS Code feature playbook covers every
contributed command and view, that setting IDs are documented, and that every
example source/resource is linked from a step-by-step guide section. It also
checks that README/playbook relative links resolve inside the packaged
extension, plus screenshot and workflow-matrix coverage.

For the repository's focused verification gates and complete commands, see
[AGENTS.md](AGENTS.md). These commands cover automated checks; they do not by
themselves establish live provider compatibility, desktop rendering or
installed-extension behavior.

For the guided route through maintained chapters and references, see the [documentation book](docs/BOOK.md).

## Configuration backup and restore

Use `./configmanager.sh collect "$HOME/tlal-settings.config.zip" --vscode --browser-origin http://127.0.0.1:8000`
to collect suite/RabbitHole settings and API keys into one private ZIP. Use
`./configmanager.sh restore ARCHIVE --dry-run` to review a restore, then add
`--overwrite` and the archive's browser/editor flags to restore it. Archives
contain plaintext credentials. See the [configuration manager guide](docs/CONFIGMANAGER.md)
for coverage, custom paths, environment activation and maintenance requirements.

Run `./localrelayinference.sh` for an optional named configuration backup followed by
local relay + pinned Hugging Face LFM3 startup and RabbitHole configuration.
See [all parameters and actual VS Code screenshots](docs/LOCALRELAYINFERENCE.md).
