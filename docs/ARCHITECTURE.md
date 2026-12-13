# Logical architecture

TLAL OS has three ways to host agent behavior: the RabbitHole editor and CLI,
the language SDKs, and browser clients built with the shared UI modules. They
can use the same local server and provider services, but none requires every
other component.

The overview diagram is in the [repository README](../README.md#logical-architecture).

## Components

| Component | Role | Runs where |
| --- | --- | --- |
| RabbitHole VS Code extension and CLI | Presents the agent, approvals, trace and session controls. | VS Code host or local terminal. |
| Native Rust worker | Executes RabbitHole model turns and host tools over a local JSON-lines process. | Child process started by the extension or CLI. |
| Python, JavaScript/TypeScript and Rust SDKs | Provide agent runtimes and integration interfaces for embedding in other hosts. | The embedding application's runtime. |
| `shared-suite/`, `shared-ai/`, `shared-agent/` | Reusable browser workspace, chat and coding-agent UI modules. | Browser client. |
| Python server and relay | Provides local model routing and optional HTTP services such as research, resource catalogs, SuiteDB and local inference management. | Local machine. |
| MCP servers | Expose selected task-tracker and code-host integrations to a configured agent host. | Separate local processes. |

The Agent Multiplexer's project, board, task, run-attempt, session and worktree
relationships are shown in the [logical entity model](ENTITY-MODEL.md).

## Request flow

1. A user starts a session in VS Code, the CLI, an SDK host or a browser client.
2. The selected runtime builds model requests and chooses tools allowed by that
   host. A model endpoint can be configured directly or reached through the
   local relay.
3. The host checks permissions and approval rules before workspace edits,
   commands or external integration calls. The model response alone cannot
   grant those permissions.
4. The runtime records the response and tool results in its session store. By
   default, workspace and session data are local. RabbitHole can optionally use
   a configured shared database for supported session state.

## Boundaries

- The local server is optional for the RabbitHole VS Code extension and CLI;
  both bundle the native worker and can use a direct provider endpoint.
- Browser clients can compose the shared modules without adopting an SDK. Each
  host supplies its application shell, document model and client adapters.
- SDK runtimes expose host tools through their integration contracts. A model
  callback supplies model behavior; filesystem, process, network and MCP access
  come from the host and its configured policies.
- MCP servers are explicit integrations. A configured server does not imply
  that every agent or workflow can call every tool it exposes.
- Browser-local storage, server-side data and RabbitHole's optional shared
  session database are distinct stores with separate configuration and lifecycle.

For host-specific integration requirements, start with the
[SDK HOWTO](../codingagentlib/README.md#howto) and the
[server guide](../server/README.md).
