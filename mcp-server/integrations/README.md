# Vendor MCP integrations

Use the provider's hosted MCP server through the MCP client in the selected agent
host. This keeps provider OAuth, tenant consent, and API policy in the provider
and host. The Suite does not proxy these requests or keep provider credentials.

## Connect from VS Code

For a Copilot session, select the **Copilot** harness, open **Chat: Open
Customizations**, choose **MCP Servers**, then **Add Server**. Add the provider's
HTTP endpoint from the table below and complete its sign-in flow. Configure the
server in the Copilot user file (`~/.copilot/mcp-config.json`, or
`$COPILOT_HOME/mcp-config.json`) for personal use, or in a workspace-root
`.mcp.json` when workspace MCP configuration is enabled. Both current Copilot
files use the `mcpServers` format. The older `.vscode/mcp.json` `servers` format
belongs to VS Code's deprecated Local harness; see the
[VS Code configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)
before reusing an existing file.

Add only providers needed for the work. Provider servers may expose tools that
create, update, or delete remote data; review the discovered tools and provider
permissions before use. Configuration alone does not confirm that sign-in and a
tool call work.

## Available upstream servers

| Provider | Endpoint | Authentication and setup |
| --- | --- | --- |
| GitHub | `https://api.githubcopilot.com/mcp/readonly` | Sign in through the MCP client. This endpoint restricts the server to read-only tools. Remove `/readonly` only when write tools are intentionally needed. [Official server](https://github.com/github/github-mcp-server) |
| Linear | Local `tracker-mcp-server` (see below); upstream MCP: `https://mcp.linear.app/mcp/readonly` | The local tracker connector already supports Linear. For the vendor-hosted MCP, sign in through an OAuth-capable MCP client; remove `/readonly` only when write tools are intentionally needed. [Setup](https://linear.app/docs/mcp) |
| GitLab | `https://gitlab.com/api/v4/mcp` | OAuth discovery or a scoped GitLab access token. Self-managed instances use their own host. [Setup](https://docs.gitlab.com/user/model_context_protocol/mcp_server/) |
| Slack | `https://mcp.slack.com/mcp` | Requires an approved internal or Marketplace Slack app and its registered OAuth client ID; Slack does not support Dynamic Client Registration. [Setup](https://docs.slack.dev/ai/slack-mcp-server/) |
| Google Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and Gmail API, and an AI-agent OAuth client with the required scopes. [Setup](https://developers.google.com/workspace/guides/configure-mcp-servers/) |
| Google Drive | `https://drivemcp.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and Drive API, and an AI-agent OAuth client. [Setup](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server) |
| Google Docs | `https://docsmcp.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and Docs API, and an AI-agent OAuth client. [Setup](https://developers.google.com/workspace/docs/api/guides/configure-mcp-server) |
| Google Sheets | `https://sheetsmcp.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and Sheets API, and an AI-agent OAuth client with the required scopes. [Setup](https://developers.google.com/workspace/guides/configure-mcp-servers/) |
| Google Slides | `https://slidesmcp.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and Slides API, and an AI-agent OAuth client with the required scopes. [Setup](https://developers.google.com/workspace/guides/configure-mcp-servers/) |
| Google Calendar | `https://calendarmcp.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and Calendar API, and an AI-agent OAuth client with the required scopes. [Setup](https://developers.google.com/workspace/guides/configure-mcp-servers/) |
| Google Chat | `https://chatmcp.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and Chat API, and an AI-agent OAuth client with the required scopes. [Setup](https://developers.google.com/workspace/guides/configure-mcp-servers/) |
| Google Tasks | `https://tasksmcp.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and Tasks API, and an AI-agent OAuth client with the required scopes. [Setup](https://developers.google.com/workspace/guides/configure-mcp-servers/) |
| Google People API | `https://people.googleapis.com/mcp/v1` | Requires a Google Cloud project, enabled MCP service and People API, and an AI-agent OAuth client with the required scopes. [Setup](https://developers.google.com/workspace/guides/configure-mcp-servers/) |
| Notion | `https://mcp.notion.com/mcp` | OAuth; access follows the signed-in user's Notion permissions and workspace admin controls. [Setup](https://www.notion.com/help/notion-mcp) |
| Day AI | `https://day.ai/api/mcp` | Hosted MCP with OAuth. Sign in through an MCP client and review the tools exposed to the signed-in Day AI user. [Setup](https://day.ai/guides/connect-a-custom-mcp-server-to-day-ai) |
| Grain | `https://api.grain.com/_/mcp` | Hosted MCP; authenticate through Grain OAuth or a supported personal access token. Tool availability depends on the Grain plan and user permissions. [Setup](https://developers.grain.com/mcp/) |
| Pylon | US `https://mcp.usepylon.com`; EU `https://mcp.eu.usepylon.com` | Hosted Streamable HTTP MCP. Authenticate with OAuth or a supported API token; access follows the Pylon user's role and MCP Access permission. [Setup](https://www.usepylon.com/integrations/mcp) |
| Exa Search and Exa Agent | `https://mcp.exa.ai/mcp` | Hosted Streamable HTTP MCP. Keyless access has free search limits; Exa Agent's multi-step research tool requires sign-in or an API key. [Setup](https://exa.ai/mcp) |
| Keenable Search | `https://api.keenable.ai/mcp` | Hosted Streamable HTTP MCP; optional `X-API-Key` header for account usage and limits. Keyless access uses a shared public tier with provider-controlled limits. [Setup](https://keenable.ai/mcp) |
| StackOne | `https://api.stackone.com/mcp` | Requires a StackOne API key and linked account ID; send them using the provider's required headers. Limit enabled actions in StackOne first. [Setup](https://pydantic.dev/docs/ai/harness/stackone/) |
| You.com Search | `https://api.you.com/mcp` (OAuth/API key); keyless `https://api.you.com/mcp?profile=free` or `/mcp/free` | Hosted Streamable HTTP MCP. The free profile exposes search, extraction and discovery without credentials. The default authenticated allowlist also omits research and finance; explicitly enable them with `?tools=you-research,you-finance` or use their dedicated endpoints below. [Setup](https://you.com/docs/agents/mcp-server) |
| You.com Research | `https://api.you.com/mcp/research` | Hosted Streamable HTTP MCP exposing only `you-research`. Requires OAuth or a bearer API key; the free profile has no research access. [Setup](https://you.com/docs/agents/mcp-server) |
| You.com Finance Research | `https://api.you.com/mcp/finance` | Hosted Streamable HTTP MCP exposing only `you-finance`. Requires OAuth or a bearer API key; the free profile has no finance access. [Setup](https://you.com/docs/agents/mcp-server) |
| Pixeltable Cloud | `https://www.pixeltable.com/mcp/cloud` | Hosted MCP with AuthKit sign-in. Access and writes are scoped to the signed-in Pixeltable Cloud organization; use its `?read_only=true` option for read-only access. [Setup](https://www.pixeltable.com/open-source/pixeltable-mcp-server) |
| PostHog | `https://mcp.posthog.com/mcp` | Hosted MCP with browser authentication and automatic US/EU account routing. Review read/write tools and organization policy. [Setup](https://posthog.com/docs/model-context-protocol) |
| Pydantic Logfire | US `https://logfire-us.pydantic.dev/mcp`; EU `https://logfire-eu.pydantic.dev/mcp` | Hosted MCP with browser OAuth or a scoped bearer token. Telemetry may contain user-controlled text; treat results as untrusted. [Setup](https://pydantic.dev/docs/logfire/guides/mcp-server/) |
| Ordinal | `https://app.tryordinal.com/mcp` | Hosted MCP with browser sign-in. Tools can draft and schedule posts or access analytics; check the selected tool's effect before approving. [Setup](https://docs.tryordinal.com/mcp/introduction) |
| Atlassian Rovo | `https://mcp.atlassian.com/v2/mcp` | OAuth 2.1; exposes supported Jira, Confluence, Bitbucket and Rovo tools according to account access. [Setup](https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server) |
| AWS | Region-specific, such as `https://aws-mcp.eu-central-1.api.aws/mcp` | Hosted OAuth is available; SigV4 is another option through AWS's local proxy. Choose the correct region and least-privilege permissions. [Setup](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/getting-started-aws-mcp-server.html) |
| Datadog | Region/site-specific, for example `https://mcp.datadoghq.com/v1/mcp` | OAuth and a site-specific endpoint. Some sites are not supported. [Setup](https://docs.datadoghq.com/mcp_server/setup/) |
| Microsoft Work IQ (including Teams) | `https://workiq.svc.cloud.microsoft/mcp` | Microsoft Entra sign-in and tenant consent/policy. Work IQ can access Microsoft 365 resources including Teams messages. [Overview](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/mcp/overview) |

Provider endpoints and setup requirements can change; follow the linked official
documentation when adding a server. Google requires a registered client because
its OAuth server does not support Dynamic Client Registration. For Slack, the
client app must be eligible to use Slack MCP. The default VS Code sign-in flow
cannot create either provider's required app registration for you.

Google's `/mcp/v1` servers can use server-driven form elicitation for approvals.
Use the provider's `/mcp/v1self` endpoint only with a host that cannot handle MCP
form elicitation; it exposes a more limited tool set. The People API does not
offer `/mcp/v1self`. See Google's [elicitation guide](https://developers.google.com/workspace/guides/mcp-elicitation).

## Local integrations without a vendor-hosted MCP endpoint

Some Pydantic Harness integrations are local workspace tools rather than remote
MCP services:

| Integration | Local interface | Notes |
| --- | --- | --- |
| LocalStack | `npx -y @localstack/localstack-mcp-server` | Official local stdio MCP server. Requires Docker and `LOCALSTACK_AUTH_TOKEN`; it manages a LocalStack container and provides scoped AWS CLI/deployment tools. Set `LOCALSTACK_AWS_WORKDIR` to bound local file access. [Setup](https://docs.localstack.cloud/aws/developer-tools/running-localstack/mcp-server/) |
| Macroscope | `macroscope codereview --raw` | Pydantic Harness invokes the installed Macroscope CLI in the repository workspace. The official Harness path is not a hosted MCP endpoint; use the documented CLI or a separately reviewed MCP adapter. [Harness setup](https://pydantic.dev/docs/ai/harness/macroscope/) |

## Local Suite servers

The repository also provides independently hosted stdio MCP servers:

- `tracker-mcp-server`: Jira, Linear, Shortcut, Azure DevOps, GitHub Issues and
  Projects, GitLab, YouTrack, Plane, OpenProject, Redmine and Taiga. Its task
  board bridge is described in the [tracker specification](../../specs/AGENT-MULTIPLEXER-TRACKER-SYNC-SPEC.md).
  Build from its package with
  `cargo build --release --locked --manifest-path mcp-server/tracker/Cargo.toml`;
  the binary is `mcp-server/target/release/tracker-mcp-server` (add `.exe` on
  Windows).
- `service-mcp-server`: read-only GitHub.com and GitLab.com repository, pull/merge
  request and CI visibility. Build with:

  ```sh
  cargo build --release --locked --manifest-path mcp-server/code-hosting/Cargo.toml
  ```

  Add it to an MCP client as a local stdio server and set the command to the
  full path of `mcp-server/target/release/service-mcp-server` (add `.exe`
  on Windows). Its token argument is
  only suitable for a client that collects secret tool arguments outside the
  model conversation; otherwise, use the provider's OAuth server above.

## Not included

- **Discord guild operations:** no first-party operational Discord MCP endpoint
  is documented here. Community servers need a separate review before adoption.
- **Kubernetes:** no first-party hosted Kubernetes MCP endpoint is included.
  Local/community servers require a separate review of kubectl context, RBAC,
  namespace scope, and write-capable tools.

These are catalog gaps, not claims that no third-party MCP servers exist.

## Use a hosted MCP server from Portable SDK v1

Python and JavaScript callers can connect to a provider's Streamable HTTP MCP
endpoint with `HttpMCPTransport` / `httpMcpTransport`. Supply a host-owned header
callback for credentials and an explicit per-tool trust callback; prefix tools
when more than one provider is attached. The SDK transport does not perform
browser OAuth, refresh credentials itself, or attest to a provider tool call.

```python
from codingagentlib.python.extensions import mcp_tools
from codingagentlib.python.mcp_transports import HttpMCPTransport

transport = HttpMCPTransport(
    'https://mcp.example.com/mcp',
    headers=host_current_auth_headers,
)
tools = mcp_tools(
    transport=transport,
    trust=review_provider_tool,
    prefix='provider_',
)
```

For OAuth providers, connect through a host MCP client that supports the
provider's authorization flow, then pass a host-owned current token through the
SDK transport; the SDK does not implement browser OAuth itself. Python's HTTP
request and header callbacks are synchronous; JavaScript's header callback may be
asynchronous. For local stdio services such as LocalStack, use the host's explicit
MCP process configuration. Imported tools still require command permission and
remain subject to the agent host's approval rules.
