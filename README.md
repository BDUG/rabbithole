<p align="center">
  <img src="assets/agentic-desktop-suite.svg" alt="TLAL OS · Local-first coding agent platform with the RabbitHole rabbit mascot" width="920">
</p>

DEV STOPPED 

# TLAL OS · Local-First Coding Agent Platform

This repo is a forkout of the development started 01/2025 in [https://github.com/BDUG/jitapps](https://github.com/BDUG/jitapps).

TLAL OS helps you build and use coding agents on your own machine. **RabbitHole**
is the VS Code extension and command-line agent. The same repository also provides
Python, JavaScript/TypeScript and Rust SDKs, browser-side UI modules, and optional
local services for model access and integrations.

The browser-side modules are reusable components for browser clients. Start with
the area you want to use or extend:

| Goal | Start here |
| --- | --- |
| Install RabbitHole and connect a model | [VS Code quick start](docs/VSCODEGETSTARTED.md) |
| Run an agent from a terminal | [Headless CLI guide](#headless-cli) |
| Reuse multi-agent role definitions | [Agent Fleets guide](codingagentlib/AGENT-FLEETS.md) |
| Build an agent with an SDK | [SDK integration guide](codingagentlib/README.md#howto) |
| Understand the parts and how they connect | [Logical architecture](docs/ARCHITECTURE.md) |
| Understand projects, tasks, runs, and worktrees | [Logical entity model](docs/ENTITY-MODEL.md) |
| Run the local relay and services | [Server guide](server/README.md) |
| Browse the maintained guides | [Documentation book](docs/BOOK.md) |


## Project and license

TLAL OS is a personal hobby project for learning, experimentation and enjoyment.
The [MIT License](LICENSE) permits commercial use; the project disclosure adds
no restrictions to that license. Bundled dependencies and skill documents
retain their respective licenses.

## Logical architecture

```mermaid
flowchart LR
    %% Left: Resources & Inputs
    Skill(("Skill")) --> Resources["Resources"]
    Agent(("Agent Persona")) --> Resources
    Workflow(("Workflow")) --> Resources
    Evals(("Evals")) --> Resources
    Tools(("Tools")) --> Resources
    MCP["MCP Server"] --> Tools

    %% RAG & Storage
    RAG["RAG System"]
    DataSources["Data Sources"] -.-> RAG
    Storage[("Storage Backend")]
    Storage --> RAG

    %% Center: Profile
    Resources --> Profile["Profile"]
    RAG --> Profile
    Profile --> Storage

    %% Top: IDEs, CLIs & SDKs
    VSCode["VSCode"] --> SDKs["SDKs (Rust / TS / Python)"]
    CLIs["CLIs"] --> SDKs
    Tools -. "Given via IDE implicitelly" .- VSCode

    %% Center-Right: Core Agent System
    subgraph AgentCore [" "]
        direction TB
        CodingAgent["Coding Agent"]
        AgentMux["Agent Multiplexer"]
        CodingAgent --> AgentMux
    end

    SDKs <--> AgentCore
    Profile --> CodingAgent
    Profile --> AgentMux

    User1(["User"]) --> AgentCore

    %% Optional isolated execution
    Docker["Docker"] --> SandboxNG["SandboxNG"]
    CodingAgent -. "isolated execution" .-> SandboxNG

    %% Far Right: Execution & Task Management
    Worktree["Worktree"]
    Task["Task"]
    Kanban["Kanban / Queue / List"]
    User2(["User"])

    CodingAgent --- Worktree
    CodingAgent --- Task
    AgentMux --- Worktree
    AgentMux --- Task
    Kanban --> Task
    User2 --> Kanban
```

The extension and CLI run the bundled Rust worker. SDK clients use the runtime
for their language. A host decides which workspace tools to expose and what
permissions they need. The local server is optional for RabbitHole; browser
clients and integrations use it when they need its relay or service APIs.
See the [architecture guide](docs/ARCHITECTURE.md) for boundaries and data flow.

## RabbitHole for VS Code

The **[RabbitHole extension](codingagentlib/vscode/README.md)** includes the
native Rust worker, so VS Code does not need a Python runtime or a local server.
Connect it directly to an OpenAI-compatible provider or route model requests
through the local relay. Runs start with edits and commands disabled; review
permissions before enabling them.

The extension includes the **Agent Multiplexer** for organizing work across
projects. Its Board shows one project's tasks, Fleet brings tasks from open
projects together, and Attention needed collects questions and reviews waiting
for you. RabbitHole also supports portable agent fleet definitions for
multi-agent runs, with optional isolated Docker execution and exportable Agent
Trails; see the [Agent Fleets guide](codingagentlib/AGENT-FLEETS.md) and
[fleet specification](specs/AGENT-FLEETS-SPEC.md). See the
[Multiplexer guide](docs/MULTIPLEXER.md) and
[logical entity model](docs/ENTITY-MODEL.md) for how projects, tasks, attempts,
sessions and worktrees fit together, plus the
[feature playbook](codingagentlib/vscode/PLAYBOOK.md).

### Headless CLI

Build the native worker and run the CLI from the repository root:

```sh
cd codingagentlib/vscode
npm ci
npm run build:native
node src/cli.cjs --workspace /path/to/project run --goal "Explain the current test failures"
```

The CLI uses the local relay by default. Runs start with edits and commands
disabled. Use `--allow-edits` to permit edits, and add
`--allow-commands --allow-command git` to allow a command. For a read-only plan,
use `--mode plan` or start the goal with `/plan`. List saved runs with
`sessions`; continue one with `resume SESSION_ID --follow-up TEXT`. Run
`npm run cli -- --help=all` for the full option reference.

### Screenshots

| RabbitHole coding agent | Agent Multiplexer board | Fleet and attention inbox |
| --- | --- | --- |
| [![RabbitHole in VS Code](assets/screenshots/rabbithole-coding-agent.png)](assets/screenshots/rabbithole-coding-agent.png) | [![Multiplexer board](assets/screenshots/agent-multiplexer-board.png)](assets/screenshots/agent-multiplexer-board.png) | [![Multiplexer Fleet](assets/screenshots/agent-multiplexer-fleet.png)](assets/screenshots/agent-multiplexer-fleet.png) |

## Coding Agent SDKs

[`codingagentlib/`](codingagentlib/README.md) provides related agent runtimes in
three languages. Shared ideas and selected protocols are documented across the
SDKs; host features differ by language and runtime.

| Language | What it provides | Guide |
| --- | --- | --- |
| Python | Workspace runtime, ReAct and planning agents, managed Python environments, memory, research and optional protocols | [Python HOWTO](codingagentlib/README.md#howto) |
| JavaScript / TypeScript | Portable agent core, browser scripts, CommonJS modules and optional local runtime adapter | [JavaScript HOWTO](codingagentlib/README.md#howto) |
| Rust | Native runtime and worker, portable core, and selected research, orchestration and protocol integrations | [Rust guide](codingagentlib/rust/README.md) |

Choose the integration first: standalone browser script, Node module, Python
runtime, Rust runtime, worker, or editor extension. The [SDK HOWTO](codingagentlib/README.md#howto)
explains the entry points and requirements. For examples, see the
[examples playbook](codingagentlib/EXAMPLES-PLAYBOOK.md). See the
[Wisper conversation protocol](specs/WISPER-SPEC.md) for the portable,
versioned conversation archive contract.

### SDK examples and usage

Run the Python examples from the repository root. Install the local SDK with
`python3 -m pip install -e ./codingagentlib`, or prefix Python commands with
`PYTHONPATH=.`. Most examples use deterministic callbacks and need no model
credentials.

| Example | What it shows | Run |
| --- | --- | --- |
| [Embedded Python agent](codingagentlib/examples/embedded.py) | Register a greeting tool and handle a model callback | `PYTHONPATH=. python3 codingagentlib/examples/embedded.py` |
| [Embedded SDK examples for JavaScript, Python and Rust](codingagentlib/README.md#sdk-example-index) | Matching provider-free registered-tool examples across all three SDKs | See the [run commands](codingagentlib/README.md#sdk-example-index) |
| [Dynamic context](codingagentlib/examples/dynamic_context.py) | Refresh context after a host tool changes editor state | `PYTHONPATH=. python3 -m codingagentlib.examples.dynamic_context` |
| [Python workspace agent](codingagentlib/examples/python_agent.py) | Read-only file discovery in an existing project | `PYTHONPATH=. python3 codingagentlib/examples/python_agent.py /path/to/project` |
| [Model mosaic](codingagentlib/examples/model_mosaic.py) | Route work among role-specific model callbacks with project context | `PYTHONPATH=. python3 codingagentlib/examples/model_mosaic.py` |
| [Extension pack demo](codingagentlib/examples/extension_pack_demo.py) | Compose local tools, audit, checkpoints and a verification gate | `PYTHONPATH=. python3 codingagentlib/examples/extension_pack_demo.py` |
| [Two views, one agent](codingagentlib/examples/two-views/README.md) | Compare Python, JavaScript and Rust SDKs through a browser UI | See the [run instructions](codingagentlib/examples/two-views/README.md) |
| [Vikingsgame flow](codingagentlib/examples/vikingsgame-multi-agent/README.md) | Bounded game research and coding flow with offline stub callbacks | `PYTHONPATH=. python3 codingagentlib/examples/vikingsgame-multi-agent/run.py --workspace /path/to/project` |
| [Corsair HD flow](codingagentlib/examples/corsair-hd-multi-agent/README.md) | Source-ledger game development flow with offline stub callbacks | `PYTHONPATH=. python3 codingagentlib/examples/corsair-hd-multi-agent/run.py --workspace /path/to/project` |

The flows expect an existing disposable workspace. Their bundled stubs do not
browse, edit files, or run project checks; read each guide before connecting
host-owned research, model, or tool callbacks. The JavaScript and desktop
capability examples, plus shared support assets, are listed in the
[complete examples playbook](codingagentlib/EXAMPLES-PLAYBOOK.md).

## Browser-side modules

The `shared-*` directories provide reusable browser components for clients that
need a shared workspace, AI chat, or coding-agent interface:

- [`shared-suite/`](shared-suite/README.md) contains browser workspace,
  persistence, import/export and review components.
- [`shared-ai/`](shared-ai/README.md) contains model-chat UI and request,
  paging, attachment and prompt helpers.
- [`shared-agent/`](shared-agent/README.md) contains browser coding-agent UI,
  orchestration and project-bridge components.

These modules are optional. SDK clients can use the runtimes directly, and
RabbitHole uses its native host.

### Browser workspace features

The shared suite modules also power workspace features in compatible browser
clients. The host app supplies its document format and validation rules; these
features do not make every client use the same document model.

- **Virtual disk and file exchange:** keep browser-local files in IndexedDB and
  connect client-provided readers and download actions.
- **Reviewed workspace tools:** search and replace, prepare explicit edits,
  create recovery points, compare saved versions, and inspect inventories and
  preflight findings before applying changes.
- **Content hub:** publish named snapshots for other suite apps on the same
  browser origin, inspect their provenance and contents, and preview an
  integration before applying it. Publishing creates a copy, not a live link.
- **Portable project archives:** export a client's native document as a
  checked ZIP and import it through the receiving client's identity and schema
  validation.
- **Google Drive:** compatible clients can explicitly load and save files,
  browse folders, and transfer project archives. This is file transfer rather
  than background synchronization; Drive setup and access requirements are in
  the [Drive guide](shared-suite/GOOGLE-DRIVE.md).
- **PC-to-PC sharing with Wormhole:** pair two running suite servers using a
  one-time code, then transfer files in either direction over an encrypted
  stream. Transfers use durable local queues and require the optional Python
  dependency on both PCs. Files are limited to 8 MiB each, with 64 MiB or 256
  unprocessed items per pairing. See the [Wormhole setup and networking
  guide](shared-suite/WORMHOLE.md).
- **Agent workflow designer:** compose agent, skill, tool, and MCP references
  into a reviewable workflow, then export it as a portable resource profile.
  Editing and exporting a composition do not execute it; see the
  [workflow designer guide](shared-suite/skill-flow/README.md).

Browser storage is scoped to the current origin and is separate from the
server filesystem. Optional integrations such as Drive and Wormhole require
their documented setup. See the [shared-suite overview](shared-suite/README.md)
for the integration model and feature guides.

## Local services and integrations

The [local Python server](server/README.md) provides a model relay and optional
services such as research, resource catalogs, local inference management and
SuiteDB. Provider settings and keys stay in local configuration. Browser-local
workspace storage is separate from server data and from RabbitHole's optional
shared session database.

The Rust [MCP servers](mcp-server/README.md) connect an agent host to selected
task trackers and code-host tools. They are separate processes with their own
configuration and permission boundaries.

## Repository map

| Path | Purpose |
| --- | --- |
| `codingagentlib/` | Python, JavaScript/TypeScript and Rust SDKs; native worker; CLI; VS Code extension; examples. |
| `shared-suite/`, `shared-ai/`, `shared-agent/` | Reusable browser workspace, AI and coding-agent modules. |
| `server/` | Local Python relay and optional service APIs. |
| `mcp-server/` | Rust MCP servers and integration guides. |
| `docs/`, `specs/` | User guides, SDK references, specifications and verification history. |

## Build and verification

Build the distributable extension or SDK packages:

```sh
./build.sh vscode --install-deps
./build.sh sdks --install-deps
```

The repository's main verification gates are listed in
[AGENTS.md](AGENTS.md). They cover the shared JavaScript modules, Python SDK and
server, and Rust SDK. Historical verification results and their limits are
recorded in the [historical verification ledger](specs/APPS-STATUS-REPORT.md).

For detailed build commands, see [Build and package](docs/BUILDING.md). For
configuration backups, see the [configuration manager guide](docs/CONFIGMANAGER.md).
