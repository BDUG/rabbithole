# MCP Server Integrations

## Purpose

Provide a clear MCP integration path for task trackers, code hosts, collaboration,
documents, cloud services, observability and web research. Use vendor maintained
remote servers through the host MCP client where available, and keep focused
local Rust servers for Suite specific behavior.

## Integration boundary

- The tracker server remains the custom connector for importing and explicitly
  publishing task records. Writes require an explicit user action and are not
  retried automatically.
- The code-host server is a separate, read-only MCP service for GitHub.com and
  GitLab.com. It exposes bounded pull/merge request, CI, repository tree and file
  reads. GitHub Enterprise and GitLab Self-Managed use the upstream provider
  servers.
- Slack, all nine generally available Google Workspace services, Notion, Day AI,
  Grain, Pylon, StackOne, Pixeltable Cloud, PostHog, Logfire, Ordinal, Exa,
  Keenable, You.com, Atlassian, AWS, Datadog and Microsoft 365 / Teams use official
  provider MCP servers through the selected MCP host. The repository does not
  proxy their credentials, store their sessions, or duplicate their API behavior.
- Exa's hosted MCP includes its multi-step Agent tool as well as search; You.com's
  research and finance tools use the hosted MCP's dedicated endpoints or explicit
  tool allowlist and are not present in the default tool list. Keep the free
  keyless search profile distinct from authenticated research access.
- Linear is already available through the local `tracker-mcp-server`; the vendor
  hosted Linear MCP is an optional additional connection. LocalStack also offers
  an official local stdio MCP server. Macroscope's Pydantic Harness integration
  invokes its local CLI and does not provide a hosted MCP endpoint.
- Discord guild operations and Kubernetes are not advertised as supported
  integrations until a first-party or specifically reviewed server is selected.

## VS Code workflow-engine connections

RabbitHole's Agent Resources view is an MCP client for supported workflow
engines. The default engine presets are LlamaIndex Workflows, n8n, Dify,
Langflow, Flowise, Temporal, Activepieces and Windmill. They use the documented
MCP server/tool interface of each engine, with Streamable HTTP for hosted or
HTTP endpoints and stdio for local servers. Temporal's supported server is
read-only workflow inspection. LangGraph is omitted because no documented
first-party MCP server interface was found; Langfuse is listed under MCP
services because its MCP server covers observability rather than workflow
execution.

| Engine | Official MCP setup reference | Preset transport |
| --- | --- | --- |
| LlamaIndex Workflows | [MCP tools and workflow example](https://developers.llamaindex.ai/python/examples/tools/mcp/) | Local stdio |
| n8n | [Connect to n8n MCP server](https://docs.n8n.io/connect/connect-to-n8n-mcp-server/) | Streamable HTTP |
| Dify | [Publish an MCP server](https://docs.dify.ai/en/use-dify/publish/publish-mcp) | Streamable HTTP |
| Langflow | [MCP server](https://docs.langflow.org/mcp-server) | Streamable HTTP |
| Flowise | [Flowise MCP capabilities](https://docs.flowiseai.com/) | Streamable HTTP |
| Temporal | [Temporal MCP server](https://github.com/temporalio/temporal-mcp) | Local stdio |
| Activepieces | [MCP overview](https://www.activepieces.com/docs/mcp/overview) | Streamable HTTP |
| Windmill | [MCP](https://www.windmill.dev/docs/core_concepts/mcp) | Streamable HTTP |

The extension discovers tools only when a connection is created or the user
chooses **Refresh tools**. Catalog reads and opening the editor do not contact an
MCP endpoint or start a local process. After extension restart, users refresh
each connection before its tools appear in chat or the workflow designer. Every
selected external tool call requires a modal approval; tool descriptions,
arguments and results are untrusted. Plan-mode requests do not receive remote
MCP tools. Endpoint configuration and credentials are stored in VS Code
SecretStorage; the global resource catalog stores no MCP credentials.
Local stdio commands use literal arguments with `shell: false` and inherit only
standard runtime variables plus the values explicitly entered for the server.
They still run as the VS Code user's OS account with normal filesystem and
network access; this connection is not a sandbox. Creating or refreshing a
stdio connection requires VS Code Workspace Trust and a user-initiated action.

Exact normalized name matches to local native tools are displayed as suggestions
only. Remote tools remain distinct MCP-backed tool steps and are never silently
substituted for native implementations. Native workflow definitions use
`suite-tool-workflow/v2` JSON with `format`, `id`, `name`, `description`,
`inputs` and `steps`. The Agent Resources designer edits these workflows in both
table and graph views. Imports remain inert. n8n-native workflow JSON also has a
native editing mode and can be created or updated through the n8n public REST
API; its API URL and `X-N8N-API-KEY` are entered for each publish action and are
not persisted. See the [n8n API reference](https://docs.n8n.io/connect/n8n-api/api-reference/)
and [authentication guide](https://docs.n8n.io/connect/n8n-api/authentication/).
Creating/updating an inactive draft and publishing active are explicit user
choices. The MCP connection itself only exposes approved tools;
it does not supply a generic workflow publish API. Other foreign workflow
formats remain inert and are not translated into Suite workflow definitions.

Native Suite workflows can run in the local relay after an explicit modal
approval. The designer serializes supported native tool nodes into the relay's
versioned SQLite workflow library, runs a pinned revision after preflight, and
retains a relay audit session. The adapter supports at most 16 tool steps per
run; agent, skill and reviewer references remain prompt/orchestration metadata.
Existing relay permission checks, command allowlists and workflow validation
remain authoritative. The Agent Multiplexer board and its task-flow visualization
are separate from these workflow definitions.

## Security and operations

- Remote server endpoints are explicit, provider-owned URLs. OAuth, tenant policy,
  API scopes and data access are controlled by each provider and MCP host.
- Provider configuration examples contain no secrets. Provider-specific OAuth
  client registration and tenant/cloud setup requirements are documented next to
  the endpoint.
- Multiple MCP servers can be mounted in a single portable SDK agent only when
  exposed tool names are namespaced and the original remote names remain pinned
  for `tools/call`. Built-in HTTP clients reject redirects, bound response bodies
  and use host-owned headers. A caller-supplied low-level request/fetch callback
  owns equivalent redirect and response-size safeguards. Tool discovery follows
  MCP cursors under a configurable hard tool cap and rejects repeated cursors,
  overflow and partial catalogs.
- The custom code-host service uses fixed HTTPS API origins, rejects redirects,
  bounds response sizes and exposes GET-only tools. Repository text and metadata
  are untrusted input.
- Tracker writes and the upstream providers' write-capable tools must remain
  visible as external actions with provider authorization and host approval
  behavior intact.

## Acceptance criteria

- The integration guide distinguishes local Suite servers from vendor-hosted
  upstream servers and gives the currently supported endpoint and setup link for
  each provider.
- The guide identifies auth prerequisites and providers that are not integrated.
- The guide covers the Pydantic Harness integration list and distinguishes
  provider-hosted MCP services from local CLI or stdio integrations.
- The VS Code guide lists the MCP-capable workflow-engine presets, their setup
  links, the read-only Temporal boundary, manual discovery behavior and the
  native `suite-tool-workflow/v2` format, n8n REST publishing boundary and local
  relay execution limits.
- No shared MCP configuration contains API tokens, OAuth client secrets or
  workspace credentials.
- The Rust custom code-host binary compiles as a standalone MCP server.
- No claim of live provider interoperability is made without a real authenticated
  tool call against that provider.
