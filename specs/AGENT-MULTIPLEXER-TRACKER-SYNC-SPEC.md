# VS Code Agent Multiplexer external task source

## Purpose

The VS Code Agent Multiplexer can use an external task system as an optional,
workspace-scoped source for task drafts. A user may import task descriptions and
explicitly publish a local task title and goal through the Rust tracker MCP
server in [`mcp-server`](../mcp-server/README.md).

Supported providers include Jira, Linear, Shortcut, Azure DevOps, GitHub Issues,
GitHub Projects, GitLab, YouTrack, Plane, OpenProject, Redmine, and Taiga.

## Architecture

The VS Code webview sends commands to the extension host. The extension host
calls the local Suite server at `POST /api/trackers`; the bridge launches the
Rust MCP stdio server and forwards one tool call. The headless CLI uses the
same bridge and tracker binary. Requests require a loopback Suite origin,
same-origin request metadata, and `X-Architex-Request: 1`. Redirects are
rejected, responses are bounded, and writes are never retried.

The VS Code workspace setting stores provider and project identifiers, API
base URL, and Jira API selection details. It never stores credentials. The
extension asks for a token for each explicit synchronization or publish action.
The CLI accepts the same non-secret fields in a user-selected JSON input for a
single action; it has no tracker config file or token store. It reads the token
through hidden terminal input for each action.

## Import and refresh

- Sync is a user action. It reads pages of at most 100 records, following
  provider page/cursor metadata or splitting a single-list response for up to
  10 pages (1000 records), and adds
  previously unlinked records to the current workspace board as drafts.
- Existing tasks are matched by provider, base URL, target, workspace, project,
  and provider issue ID. Sync does not delete tasks or change their Multiplexer
  status, permissions, execution settings, comments, or dependencies.
- A linked task retains the remote key, URL, source status, and field hashes.
  Refreshes can update title and goal when only the remote value changed.
  Local-only edits remain in place. If both sides changed since the last sync,
  neither value is overwritten and the conflict is reported for review.
- External lifecycle values remain descriptive metadata and never queue or run a
  local task.

## Explicit publish

A user may create a remote issue for a saved task or update an issue already
linked to that task. A native confirmation identifies the remote provider and
operation. Only the task title and goal are sent as summary and description.
There is no automatic publish, comment sync, sprint sync, lifecycle mapping, or
write retry. If a timeout or transport failure leaves the remote outcome
uncertain, inspect the provider before retrying.

GitHub Projects creates or links a repository issue and may add it to a Project
V2 board. Project fields can be changed through their separate MCP tools; the
Multiplexer task action does not write those fields.

## Provider details and limits

- Jira Cloud uses REST v3 with the account email and API token; Jira Data Center
  may use REST v2 with a personal access token.
- Azure DevOps uses an organization base URL, project, and work item type.
- GitHub Projects uses a Project V2 node ID and GraphQL; issue creation also
  requires a repository. If the optional workspace repository is blank, the
  Multiplexer asks for `owner/repository` for that publish action only.
- A sync follows provider pagination or splits single-list results for at most
  10 pages. Provider cursors are opaque values passed back to the same tracker
  operation; the bridge does not follow arbitrary remote URLs. The 100-task
  local board limit still applies. Results indicate when more records remain
  beyond the page cap. Live provider qualification is not provided by the local
  bridge.

## Acceptance requirements

- VS Code configuration is scoped to the open workspace and contains no token;
  CLI source settings are one-shot input and contain no token.
- Sync works only through the configured same-origin local Suite service.
- Imported records are drafts and do not inherit external lifecycle status.
- Refresh does not replace locally edited fields and reports two-sided conflicts.
- Publish requires a native confirmation and saves the returned issue reference.
- Headless CLI tracker actions require the current local board revision, reject
  active task runs, and display a confirmation before provider requests or
  writes; `--yes` does not bypass the hidden token prompt.
- A failed or timed-out write is never silently repeated.
- Board state changes during a remote list request are detected before local
  writes are saved.
