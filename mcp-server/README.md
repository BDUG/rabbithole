# Local Suite MCP servers

The task tracker server in `tracker/` connects the VS Code Agent Multiplexer to
external task systems through an optional, per-workspace task source. It exposes
a provider-neutral interface for importing tasks and explicitly publishing a
task title and goal.

## Build and use

Each first-party local MCP server has an independent package and `src/main.rs`
under its own directory. The root Cargo workspace shares dependency resolution
and a lockfile; build an individual integration with its package manifest.

Build the tracker server with:

```sh
cargo build --release --locked --manifest-path mcp-server/tracker/Cargo.toml
```

The binary is `mcp-server/target/release/tracker-mcp-server` (add `.exe` on
Windows). It speaks MCP `2025-11-25` over stdio, writes protocol frames to
stdout, and sends diagnostics to stderr. Any MCP client can launch this binary
with stdio transport. The independently maintained MCP client check and its
local run instructions are in [`interop-test/README.md`](interop-test/README.md).

The Suite server also provides the same-origin `POST /api/trackers` adapter used
by the VS Code Multiplexer and headless RabbitHole CLI. Build the binary on the
Suite server host before using tracker actions; the adapter selects the release
or debug binary and returns a build instruction when neither exists. VS Code
configuration is stored per workspace and contains provider and project
identifiers only. The CLI instead reads one-shot non-secret source JSON. Both
clients request a token for every explicit sync or publish action.

## Providers and tools

The server supports Jira, Linear, Shortcut, Azure DevOps, GitHub Issues,
GitHub Projects, GitLab, YouTrack, Plane, OpenProject, Redmine, and Taiga.
Jira Cloud uses REST v3 with the account email and API token; Jira Data Center
can use REST v2. Azure DevOps requires an organization base URL, project name,
and work item type. GitHub Projects uses a Project V2 node ID and GraphQL; a new
issue also needs a repository so it can be added to that project. When no
repository is saved in the workspace source, the Multiplexer asks for
`owner/repository` for that publish action and does not save it.

- `tracker_list_issues` returns one page of up to 100 normalized records, an
  opaque `nextCursor` when another page is available, and `hasMore` at the
  10-page boundary. Provider cursors are bound to their tracker operation.
- `tracker_create_issue` creates one issue, story, or work item.
- `tracker_update_issue` updates the title and description of an explicitly
  linked item.
- `github_projects_add_item` adds an existing issue or pull request node to a
  GitHub Projects V2 board.
- `github_projects_update_item_field` updates a text or single-select project
  field; a single-select value is the option's node ID.

Multiplexer source sync is additive: new remote records become local drafts,
and status values remain source metadata. Refreshes update only unedited title
and goal fields; conflicting local and remote edits are preserved for review.
Publishing is an explicit, confirmed create or update of the selected task's
title and goal. Task status, permissions, comments, and sprint state are not
synchronized.

## Request boundaries

Tokens are accepted per call and are not written to configuration, task boards,
session storage, or tool results. The HTTP adapter accepts same-origin loopback
requests with `X-Architex-Request: 1`; redirects are rejected, responses are
bounded, and writes are never retried. Remote writes cannot be undone locally.
If a request times out or does not return a confirmed result, inspect the remote
destination before trying again. Tracker sync follows provider page and cursor
metadata, or splits single-list results into bounded pages, for at most 10
pages (1000 records). It does not follow remote-supplied URLs; the local
Multiplexer board still holds at most 100 tasks. Connectors do not delete remote
items or synchronize comments. Provider APIs have not been live-qualified
against user instances.

## GitHub and GitLab code-host MCP server

The separate `service-mcp-server` binary exposes read-only repository,
pull/merge request, and CI visibility tools. Build the code-host integration
from its own package:

```sh
cargo build --release --locked --manifest-path mcp-server/code-hosting/Cargo.toml
```

Its binary is `mcp-server/target/release/service-mcp-server` (add `.exe` on
Windows).

The binary speaks MCP `2025-11-25` over stdio. Its tools are:

- `code_host_list_pull_requests` — list up to 50 GitHub pull requests or GitLab
  merge requests.
- `code_host_get_pull_request` — read one request and its description, author,
  branches, timestamps, and links.
- `code_host_list_ci_runs` — list GitHub Actions runs or GitLab pipelines.
- `code_host_list_repository_files` — list up to 100 paths at a branch, tag, or
  commit.
- `code_host_read_file` — read one UTF-8 file up to 1 MB.

GitHub targets use `owner/repository`; GitLab targets use a project path or ID.
Only GitHub.com and GitLab.com are supported by this binary. Use vendor-provided
MCP servers for GitHub Enterprise, GitLab Self-Managed, Slack, Google Workspace,
Notion, Atlassian, AWS, Datadog, and Microsoft Teams. See the
[vendor integrations guide](integrations/README.md) for endpoints and provider
auth requirements. Discord guild operations and Kubernetes are not in the
supported catalog; the guide records those gaps.

The API token is supplied on every tool call, is marked write-only in the input
schema, and is never retained by this server. Only use an MCP client that lets a
person enter it directly in a secure argument form; never place it in a prompt.
The tools only issue bounded HTTPS `GET` requests to fixed GitHub.com and
GitLab.com API origins, disable redirects, cap responses at 1 MB, and expose
repository text as untrusted data. No repository write, PR/MR comment, merge,
branch, or pipeline action is available.
