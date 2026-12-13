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
- Inspect reports scope names but redacts archived absolute source paths; source
  paths are descriptive metadata and never direct restore destinations.
- On POSIX, plain ZIP archives, temporary credentials and recovery journals use
  owner-only file permissions and private temporary directories; key values
  never appear in reports. New archives are synced to a private same-directory
  temporary file, published atomically without replacing an existing target, and
  followed by a parent-directory sync. On Windows, ConfigManager sets private
  ACLs on owned files and manager staging directories, granting access only to
  the current user and SYSTEM; user-selected destination parent directories are
  unchanged. Failure to apply those ACLs prevents private data from being written.
  Windows directory-entry flush durability is not provided by the current
  standard-library implementation.
  No upload or telemetry. `.zip` and `.rho` archives remain plaintext. The CLI
  and Configurator can optionally encrypt the ZIP to an age recipient in a
  `.age` envelope; inspect/restore require an explicit age identity file. PQ
  recipients require age v1.3+; age v1.4 key generation defaults to PQ, and
  native classic X25519 and PQ recipients cannot be mixed in one archive.
- A maintained inventory drives automatic/default/custom-path discovery. Runtime
  server-settings references and CLI overrides are honored without evaluation.
- SQLite configuration libraries use the backup API, including committed WAL.
- Restore checks version, paths, duplicate members, symlinks, bounds and hashes
  before mutation; destinations come from current inventory/explicit mappings,
  never arbitrary absolute paths inside an archive. Duplicate and parent/child
  destination conflicts are rejected before creating the restore journal.
  ZIP file size, central-directory size, member count and manifest size are
  preflighted before Python parses ZIP entries or loads the manifest. The limits
  are 576 MiB compressed, 32 MiB central directory, 20,000 members including
  the manifest, and 16 MiB manifest; uncompressed payload remains limited to
  512 MiB.
  Existing destinations must
  be regular files; special files are rejected without blocking. Existing
  files require an explicit overwrite option; failures roll back changed files and successfully
  imported editor/browser surfaces where possible. Browser restore captures the
  previous state and applies the archive in one origin-local exchange; an
  exchange failure rolls that origin back in the page before reporting failure.
  Rollback failures are reported without skipping attempts on remaining surfaces.
  Restore operations sharing the same user configuration directory are
  serialized by an OS-level lock. `--dry-run` is read-only and refuses to
  proceed while an interrupted restore needs recovery.
- Before filesystem mutation, restore writes original file contents and modes to
  owner-only journals under `XDG_CONFIG_HOME/tlal-os/configmanager/restore-transactions`.
  The combined rollback snapshot is bounded by the same 512 MiB limit as the
  uncompressed archive, and each staged copy enforces its remaining budget while
  streaming so concurrent file growth cannot exceed that bound.
  Backup hashes are checked before recovery changes any destination. A committed
  marker is synced after filesystem and bridge imports succeed. The
  next restore automatically rolls back any uncommitted journal, using the same
  destination mappings; committed journals are cleaned up. These journals can
  contain credentials and are transient recovery data, never archive inputs.
  Committed journal cleanup removes rollback data before its commit marker, so
  a cleanup interruption cannot turn a completed restore into a rollback.
  POSIX restore and recovery flush file metadata and destination directories
  before discarding the recovery journal. Windows power-loss durability for
  directory-entry changes is not qualified.
  Recovery covers filesystem destinations only: a process or power failure
  cannot make filesystem changes and separate browser/editor bridge imports a
  single atomic transaction.
- Environment restores are quoted data in a private env file, not executed or
  silently inserted into the caller shell. Running hosts/editors must be stopped
  for filesystem restoration; live browser/editor bridges restore their own state.
  The maintained environment inventory includes AWS Bedrock access key ID,
  secret access key and optional session token used by relay provider profiles,
  plus custom XDG configuration/data roots for review. Archived environment paths
  never select restore destinations; nondefault target roots require explicit
  scope mappings.
- Browser bridge is bound to explicit loopback origin and a short-lived capability;
  it captures origin localStorage and typed IndexedDB values. Tab-scoped
  sessionStorage, including unsaved recovery drafts, is excluded. Editor bridge uses the extension's API to
  restore plaintext exported keys into encrypted SecretStorage. Neither bridge
  executes archived commands or starts an agent/model.
- Browser restore replaces captured localStorage keys and IndexedDB records;
  stale keys and records absent from the archive are cleared. IndexedDB database
  shells absent from the snapshot remain empty rather than being deleted because
  a blocked browser `deleteDatabase` request cannot be canceled safely.
- RabbitHole shared-database credentials are keyed by provider and endpoint
  origin in SecretStorage; SurrealDB credentials also include namespace and
  database. The archive follows the extension's registered
  secret-key inventory and round-trips these credentials without placing key
  values in settings or workspace files.
- Agent Resources MCP endpoint, header, VS Code authentication-provider ID/scope,
  and stdio configurations use UUID-scoped VS Code SecretStorage entries and
  are eligible for the same explicit portable configuration exchange. A
  provider access token is resolved by VS Code at runtime and is not copied into
  the RabbitHole MCP secret; it is not part of this archive surface. The archive
  is plain ZIP, so it may contain static MCP tokens and local command
  configuration. Restoring connection metadata does not start servers or
  discover tools; the user must choose **Refresh tools** before a restored
  connection becomes available. A stdio server starts only during an explicit
  connect/refresh action or after per-call approval.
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
- Repository-root runtime profiles in `profiles/*.json` and their checked-in
  service schema files in `profiles/**/*.surql` are included as workspace data.
  Inspect and restore treat profile JSON as inert: they do not execute commands,
  launch services or load SQL. The Configurator accepts only host-defined
  program/service IDs and starts them only after an explicit **Start profile**.
- Configurator-managed profile data also includes resource bundles in
  `profiles/resources/*.json`, Agent Configuration profiles in
  `profiles/agent-configurations/*.json`, and compositions in
  `profiles/recipes/*.json`. All are inert JSON and remain covered by the same
  workspace archive. A recipe references one resource profile, one workflow
  ID contained in that resource, one Agent Configuration and one runtime
  profile. Recipe IDs are unique without regard to letter case. An optional
  `mcpServers` list selects host-defined first-party MCP
  server IDs. Saving validates every reference and rejects unknown or duplicate
  server IDs. Archive collection, inspection and restore never start a process.
  The Configurator's explicit **Start recipe MCP servers** action routes the
  selected IDs through the existing private VS Code URI bridge. The extension
  maps each ID to a fixed repository-owned binary, checks the repository path
  and built artifact, requires Workspace Trust and a separate modal confirmation,
  then discovers tools through the existing MCP client. Recipe data cannot
  supply commands, endpoints, arguments, headers or credentials. Connection
  metadata remains in the existing extension global state and configuration in
  SecretStorage; the generic editor archive bridge already captures these
  owners. First-party code-host and tracker servers accept tokens per tool call,
  so recipes add no credential owner. Stdio binaries run as the VS Code user's
  OS account during discovery and tool calls and do not provide an OS sandbox.
  Resource import, Agent Configuration activation and runtime service startup
  remain separate explicit actions. Other host connection secrets stay in the
  existing SecretStorage or private service configuration owners.
- The local SurrealDB administrator password is stored at
  `${XDG_CONFIG_HOME:-~/.config}/tlal-os/surrealdb/root.json`; the user-config
  inventory includes this file so a restored persistent database remains
  accessible. The archive is plain ZIP and may contain this administrator
  credential. SurrealDB's Docker data volume is application data and is not part
  of the configuration archive.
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
- VS Code user configuration discovery includes default and named-profile
  settings, keybindings, snippets, tasks, MCP declarations and per-profile
  extension manifests, prompts and chat language models. It does not copy
  installed extension binaries or profile caches. A path-free default extension
  ID/version recommendation list is projected from the shared extensions
  manifest and included in inspect/restore output; it is never installed or
  written as the target host's extension registry. Nonstandard extension roots
  are selectable with `--vscode-extensions-dir`. A selected projection of
  VS Code's `storage.json` preserves custom profile names/icons/default flags
  and workspace associations for the repository and explicitly selected
  workspaces; machine identifiers, recent workspaces and window/session state
  are excluded. Restore rebases profile locations and mapped workspace URIs,
  merges into target storage metadata, and still requires VS Code to be stopped.
  ConfigManager does not create or rename profiles, install extensions, or drive
  VS Code's profile UI. An exported `.code-profile` can be included only through
  explicit `--include`, archived and restored as inert data, then reviewed and
  imported by the user through VS Code's Profiles editor. The global extension
  recommendation list is advisory only; profile selection still comes from the
  profile-local manifests.
- Tests exercise relocated file/key roundtrips, all repository profile families
  as inert data, SQLite/WAL, tampering, traversal, conflict/rollback, env quoting,
  actual browser storage and editor SecretStorage.
- Repository agent instructions invoke the maintenance skill for every setting,
  credential, persistence-path or storage-schema change. A verification check
  detects unreviewed changes to the maintained configuration-source inventory.
- `codingagent.modelCollaboration` is a machine-scoped policy containing mode,
  budgets and purpose/role references only. The existing VS Code ConfigManager
  enumerates settings from the extension manifest and captures/restores this
  value through the generic editor settings bridge. Model routes continue to use
  `purposeModels` and the existing provider SecretStorage owner; collaboration
  adds no credential namespace or archive mapping.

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
`.rho` suffixes with the same ZIP format and validation, plus `.age` encrypted
archives when `age` is installed and the recipient/identity is supplied.
Browser origins and editor SecretStorage are opt-in and use the existing bridges. GUI restore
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

Runtime profiles are JSON files in the repository-root `profiles/` directory.
The Configurator editor saves their display name, description, selected
host-allowlisted program IDs and selected host-allowlisted service IDs. Imported
profiles remain inert until **Start profile**. The first built-in profile opens
VS Code and starts the Relay and authenticated SurrealDB concurrently. The
SurrealDB service uses a pinned Docker image, a loopback-only port, a persistent
named volume and private administrator credentials; it deploys the checked-in
`profiles/surrealdb/schema.surql` after health succeeds. Stop only affects
services whose recorded process/container identity matches this Configurator.
Per-user database tokens are created on explicit request and go into each
collaborator's VS Code SecretStorage when configured as a Shared Database
credential. Tokens last 30 days and are renewed by signing in again with the
same database username and password. Runtime profiles, database schema and
credentials are separate owners; restoring a profile never starts its services.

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
