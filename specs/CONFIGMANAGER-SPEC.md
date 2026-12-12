# Configuration archive manager

`configmanager.sh` collects/restores the TLAL suite and RabbitHole configuration
in one versioned ZIP, including user settings and API keys. Configuration scope
includes relay/provider/image/search/server/model-hosting files, SDK/workspace
rules, profiles, skills/workflows/tool libraries, desktop configuration, VS Code
settings and portable SecretStorage, browser localStorage/IndexedDB and relevant
environment credentials. Projects, model weights, dependency caches and unrelated
application profiles are excluded. Browser/WebView stores include any app data
co-located with preferences. Browser origin and active editor profile are
explicit because filesystem discovery cannot identify their logical state.

## Invariants and acceptance

- No imported settings, shell files, scripts or archived workflows are executed.
- ZIP and temporary credentials use owner-only permissions; key values never
  appear in reports. No upload or telemetry. Archive is plain ZIP, not encrypted.
- A maintained inventory drives automatic/default/custom-path discovery. Runtime
  server-settings references and CLI overrides are honored without evaluation.
- SQLite configuration libraries use the backup API, including committed WAL.
- Restore checks version, paths, duplicate members, symlinks, bounds and hashes
  before mutation; destinations come from current inventory/explicit mappings,
  never arbitrary absolute paths inside an archive. Existing files require an
  explicit overwrite option; failures roll back changed files where possible.
- Environment restores are quoted data in a private env file, not executed or
  silently inserted into the caller shell. Running hosts/editors must be stopped
  for filesystem restoration; live browser/editor bridges restore their own state.
- Browser bridge is bound to explicit loopback origin and a short-lived capability;
  it preserves typed IndexedDB values. Editor bridge uses the extension's API to
  restore plaintext exported keys into encrypted SecretStorage. Neither bridge
  executes archived commands or starts an agent/model.
- RabbitHole shared-database credentials are keyed by provider and endpoint
  origin in SecretStorage. The archive follows the extension's registered
  secret-key inventory and round-trips these credentials without placing key
  values in settings or workspace files.
- Agent Resources MCP endpoint, header and stdio configurations use UUID-scoped
  VS Code SecretStorage entries and are eligible for the same explicit portable
  configuration exchange. The archive is plain ZIP, so it may contain MCP
  tokens and local command configuration. Restoring connection metadata does
  not start servers or discover tools; the user must choose **Refresh tools**
  before a restored connection becomes available. A stdio server starts only
  during an explicit connect/refresh action or after per-call approval.
- Headless CLI MCP connections default to
  `${XDG_CONFIG_HOME:-~/.config}/rabbithole/mcp`: connection metadata is in
  `connections.json` and UUID-scoped command, endpoint and credential values are
  in private `secrets/*.json` files. Both files are captured by the user-config
  inventory pattern and restore as inert data; restoring them never starts a
  server. The archive is plain ZIP and may contain their credentials. A custom
  `--mcp-storage` location is outside default discovery and must be selected
  explicitly with `--include` when it should be backed up.
- Headless CLI RAG integrations default to
  `${XDG_CONFIG_HOME:-~/.config}/rabbithole/rag`. Settings, provider/workspace
  state and private `secrets/*.json` credentials are included by the user-config
  inventory. The archive is plain ZIP and may contain provider credentials.
  Restored state is inert until the CLI uses it; a custom `--rag-storage` path
  is outside default discovery and must be selected explicitly with `--include`.
  The default n8n API key variable is included in the environment archive;
  credentials under caller-selected variable names require explicit `--env`.
- The self-hosted remote-control service's named `REMOTE_CONTROL_*` settings and
  `DOCKER_HOST` are included in environment backups. Its systemd environment file
  `~/.config/tlal-remote-control.env` is included by the user-config pattern.
  The service's private JSON config may live at any path and must be selected
  explicitly with `--include`; backups are plain ZIPs and can contain its
  bootstrap and provider credentials.
- The headless CLI Multiplexer stores project task definitions at
  `.codingagentlib/multiplexer/board-v1.json`; the workspace inventory includes
  that file in portable archives. Lock files and temporary atomic-write files
  are transient and are not captured.
- The VS Code Multiplexer stores evaluation suites and run-to-task references at
  `.codingagentlib/multiplexer/evals-v1.json`; the workspace inventory includes
  that file in portable archives. Suite exports contain definitions only, while
  task results remain in the task board. Lock files and temporary atomic-write
  files are transient and are not captured.
- Missing optional surfaces are reported in archive coverage; files-only backup
  must not be presented as a browser/SecretStorage backup.
- Tests exercise relocated file/key roundtrips, SQLite/WAL, tampering, traversal,
  conflict/rollback, env quoting, actual browser storage and editor SecretStorage.
- Repository agent instructions invoke the maintenance skill for every setting,
  credential, persistence-path or storage-schema change. A verification check
  detects unreviewed changes to the maintained configuration-source inventory.

## Interactive relay/editor configuration

`configrabbithole.sh` prompts for a supported relay provider and its endpoint,
model, hidden API key, token/temperature parameters and relay origin. It reuses
relay validation/private storage and the editor configuration bridge. Existing
profiles are retained, saved routing overrides require an explicit clear prompt,
and service/model execution is never automatic. Default/custom files use the
existing archive discovery and CLI mappings. Editor bridge failure before save
must leave relay files untouched; disposable tests cover this and provider/editor
configuration with private file permissions.

`configrabbithole.sh --print-config` explicitly prints saved relay configuration
and editor settings/provider SecretStorage values without redaction. It does not
write configuration or create missing files; `--no-vscode` skips editor export.
This user-selected display mode reuses the existing export bridge and introduces
no new persistence surface or archive mapping.

Web-provider automation review (2026-11-29): `server/web_models.py` owns only
process-memory request/cancellation maps and an owned Node process. Browser
contexts/cookies remain temporary and are closed on server shutdown; no profile
path, credential store, setting, environment variable or archive surface is
added. `server/server.py` only wires this lifecycle. `shared-agent/ui.js` retains
its existing per-app provider-selection localStorage key, covered by the existing
browser archive bridge. The refreshed source signatures record that review.

RabbitHole saved web result elements live in globalState `webResultElements`
(provider ID -> version/origin/CSS selector). The existing editor memento bridge
exports/restores this map; no new secret namespace or filesystem mapping is needed.

## Standalone graphical RabbitHole configuration

`rabbithole-config.sh` launches a native Rust/egui wizard with the TargetBuilder
frame; `configrabbithole.sh` delegates to it by default and preserves the former
terminal workflow through `--cli` and existing option lists. Five steps separate
file/relay selection, provider credentials, model parameters, explicit connection
tests, and save/optional editor application. GUI operation requires no VS Code.

Acceptance: offline validation and tests must not mutate files; direct provider
tests use unsaved form values and the relay's existing provider adapters; relay
tests POST the editor chat protocol to `/api/chat` and validate text output.
Network operations run outside the UI thread, use finite timeouts, reject
redirects, and never expose upstream error bodies or keys in reports. Keys use
subprocess stdin, not argv; stored keys never return to the GUI. Save retains
other profiles, uses existing private storage, requires explicit route clearing,
and reports a restart command without starting anything. Editor application is
an explicit separate bridge operation with executable/profile/user selection.

The standalone configurator's Backup & Restore tab is a graphical entry point
to `configmanager.py` for inspect, collect, and restore. It accepts `.zip` and
`.rho` suffixes with the same ZIP format and validation. Browser origins and
editor SecretStorage are opt-in and use the existing bridges. GUI restore
requires a dry run followed by explicit replacement acknowledgment; the
configmanager overwrite and rollback checks remain authoritative. No alternate
archive format or persistence mapping is introduced.

Persistence review: `scripts/rabbithole_config_backend.py` writes only existing
provider/model-hosting files and uses the existing editor bridge. The native UI
has transient form state, no own saved settings, and no new environment secret.
Default/custom file discovery and editor bridge archive mappings remain valid.
The source inventory includes both new configuration sources.


## Configurator-managed service processes

The native configurator exposes separate Relay and Local Inference lifecycle tabs.
Explicit start actions launch independent process sessions; closing the GUI does
not stop them. Private PID/command/process-group records and logs live under the
user state directory, outside the served repository. Status validates process
identity and probes relay health or local model-hosting readiness. Stop signals
only a recorded process group whose current command identity matches; never adopt
or kill an unrelated listener. Local Inference reuses the pinned launcher,
configuration paths, model/cache handling and readiness workflow, then detaches
its launcher while keeping the owned relay/Lighter group alive. Display settings,
reports and tests account for these service controls; process records add no
credentials and are not part of configuration archives.

RabbitHole session model-provider selections are stored as provider IDs in the
existing VS Code `workspaceState` memento bridge under a workspace-scoped key.
The generic memento capture/restore path includes this state; no endpoint key or
credential is stored in the route map. API credentials remain in the existing
SecretStorage `providerKey:<origin>` namespace.

Multiplexer one-time schedules are stored inside the existing workspace-scoped
`codingagent.multiplexer:v1:<digest>` board in VS Code `workspaceState`. The
existing memento archive captures/restores the full task record, including its
schedule timestamp; there is no separate scheduler database, new secret, or
filesystem mapping. The configmanager regression fixture includes a scheduled
task in its workspace-state roundtrip.

muxiX scheduled-task metadata (`scheduledAt` and `scheduleApprovedAt`) remains in
the existing `tlal-muxix-v1` board value, captured through the generic
origin-scoped localStorage bridge. A disposable Chrome collect/restore fixture
covers preservation of the scheduled task fields; no new browser key, IndexedDB
store, credential, or archive mapping was introduced.

RabbitHole Agent Harness Profiles store the active portable profile under the
existing `agent-harness-profile` VS Code `workspaceState` key. The generic
memento archive already captures/restores it. Profile files are user-selected
JSON documents; there is no new managed persistence directory, secret namespace,
or configuration-source inventory entry. Optional profile settings omit
credentials, permission grants, command allowlists, approval mode and shared
store settings.

Remote-control workspace rollback review (2026-12-12):
`server/remote_control/workspace.py` stages private task state before publishing
the task clone and removes the clone if state publication fails. This only
changes transient task workspace setup under the configured `dataDir/runs`;
task clones and run state remain runtime data outside configuration archives.
No configuration path, environment name, secret owner, or schema changed.
