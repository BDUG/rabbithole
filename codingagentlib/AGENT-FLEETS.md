# Agent fleets, pods, isolation and trails

The JavaScript, Python and Rust SDKs expose callback-based fleet coordination.
The host-independent callback API accepts 1–32 pods, each with 1–16 agents.
The portable host fleet-definition format is limited to 8 pods and 16 agents
total to match the VS Code and CLI role limits. Agents are supplied
as host callbacks; the SDK does not select models, grant tools, or start agents
implicitly. `runFleet` bounds concurrency (1–32), passes cancellation and a
shared append-only trail to each callback, and returns each result separately.
Pod membership is currently a grouping and lifecycle boundary; dependencies
between pods and shared file merging remain host responsibilities.

JavaScript validates a portable definition with `normalizeFleetDefinition`,
binds enabled agents to host callbacks with `instantiateFleetDefinition`, and
maps definitions to editor role settings with `fleetDefinitionToConfig`. Python
uses `normalize_fleet_definition` and `instantiate_fleet`; Rust uses
`normalize_fleet_definition` and `fleet_from_definition`. Callback registries,
provider clients and runtime permissions stay with the host.

Portable definitions use `codingagentlib/agent-fleet-definition-v1`. They hold
only pod/agent IDs, display metadata, enabled flags, role instructions, model
route names, permission ceilings and bounded fleet budgets. They contain no
callbacks, credentials, provider endpoints or filesystem paths. The CLI stores
workspace definitions in `.rabbithole/agent-fleets/`; VS Code uses the same
workspace store. Both hosts also support a global catalog: VS Code stores it
under `globalStorageUri/agent-fleets`, and the CLI uses `--global-storage PATH`
or `RABBITHOLE_GLOBAL_STORAGE` as the matching root. Global definitions are
reusable across projects and remain separate from workspace definitions. Fleet
management commands accept `--scope workspace|global`; `run --fleet ID
--fleet-scope global` selects a global definition. `fleet import` requires
`--yes` to replace an existing definition and `fleet delete` requires `--yes`.
VS Code's **RabbitHole: Manage Agent Fleets** lets users choose workspace or
global storage, create a definition from current roles, import/export JSON,
activate it for the workspace, and delete it. Workspace activation writes an
inert active-fleet pointer alongside the saved definitions. CLI `fleet activate
ID` changes that default and `fleet deactivate` clears it; `run --multi-agent`
reads it when no invocation fleet or role file is supplied. VS Code checks for CLI activation changes before its next non-Multiplexer run; unchanged pointers leave local role edits intact. Global activation applies to the current VS Code workspace session and does not change the workspace CLI default. Agent and role
instructions are untrusted prompt configuration; each host continues to apply
its own policy and permission ceilings.

```js
const { agentFleet } = require('@tlal/codingagentlib');
const trail = agentFleet.createAgentTrail();
const result = await agentFleet.runFleet({
  id: 'release-review', maxConcurrency: 2,
  pods: [{ id: 'review', agents: [
    { id: 'security', run: ({ signal }) => reviewSecurity({ signal }) },
    { id: 'tests', run: ({ signal }) => inspectTests({ signal }) }
  ] }]
}, { trail, signal: abortController.signal });
if (!agentFleet.verifyAgentTrail(result.trail)) throw new Error('Trail integrity failure');
```

Agent Trails use `codingagentlib/agent-trail-v1`: ordered events with timestamps,
sequence numbers and a SHA-256 hash chain. Trails are integrity-evident, not
signed, encrypted, or tamper-proof against an actor who can rewrite the whole
document. Store them in the host's session store and apply that store's access
controls and retention policy. Events should contain bounded, non-secret
metadata; do not put credentials or unrestricted prompts/tool output in them.
For native session exports, `timestampSource` distinguishes timestamps already
present on source events from timestamps generated at export time.

The JavaScript `dockerCommand`, Python `docker_command` and Rust
`docker_command` adapters launch digest-pinned images with a
read-only container root, dropped capabilities, no network, resource limits,
and the selected workspace mounted at `/workspace`. Each invokes Docker without
a shell and refuses to launch under host root. Each run uses a unique container
name; timeout or cancellation asks Docker to stop and remove that container.
The host must explicitly call an adapter and provide an installed Docker
runtime and approved image. The mounted workspace is writable by the
container, so isolation protects the host environment, not workspace contents.
This command adapter does not provide a complete agent runtime; a host must
build its agent process/image and keep model credentials outside the container
unless it deliberately provides a restricted credential bridge.
The CLI exposes the same adapter as `isolated-agent IMAGE COMMAND [ARG ...]`,
with optional JSON string arguments from `--arguments-file`; VS Code exposes
**RabbitHole: Run Isolated Docker Agent**. Both run an image's own executable in
offline Docker isolation. The image must already be present locally and contain
the executable and any local model/runtime it needs. Containers cannot reach
remote model providers because networking is disabled.
The editor command requires a local filesystem workspace, pauses other active
agent work, rejects database-backed editor filesystems, and presents the
container's write access before it starts.

VS Code's current group delegation and the CLI's `--multi-agent` route remain
host-managed integrations. They keep their existing permission, role, resume,
and audit rules; their role configuration can assign roles and delegated tasks
to named pods. Portable definitions use
`codingagentlib/agent-fleet-definition-v1`.
VS Code offers **RabbitHole: Export Agent Trail** for the current/selected
session. The CLI supports `trail SESSION_ID [--output FILE]` and `trail verify
FILE`. Host exports map native events to bounded lifecycle metadata by default;
they omit prompts and tool payloads. The SDK trail store is not yet shared with
those hosts.
