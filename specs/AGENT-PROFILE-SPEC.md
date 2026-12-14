# Agent Harness Profile Specification

## Profile types

RabbitHole uses three distinct profile concepts; they have different owners and
must not be treated as interchangeable:

1. **Resource profile** (Agent Resources) is a portable set of reusable
   resources such as skills, agent personas and workflows. It describes resource
   content and metadata for loading into the resource library. It does not choose
   the active run's permissions or configure host services. MCP connection
   credentials and live tool definitions remain managed by their connection and
   tool catalogs.
2. **Agent configuration profile** (this specification's Agent Profile) defines
   the harness's planning context: ontology, semantic workflow, constraints,
   preferred resource references, optional non-secret settings snapshot,
   new-run defaults and task worktree storage preference. It can refer to
   resources but does not package or install them. Loading it activates guidance
   and preferences; it does not start services or grant capabilities.
3. **Runtime profile** (ConfigManager / Configurator `profiles/*.json`) selects
   host-defined programs and services and their runtime configuration. It is
   inert data until the user explicitly starts the profile. It does not define
   agent planning context or package Agent Resources.

Use the owning editor and storage format for each type. In particular, an
Agent Profile's `resources` field is a list of IDs, not an embedded resource
profile, and its optional `configuration.settings` snapshot is not a runtime
profile.

Agent Resources can export the global skills, agent personas and workflows as
`rabbithole-resource-profile/v1` JSON and import that bundle into another
installation's global library. Import merges new IDs and keeps existing entries
with matching IDs. The bundle excludes native/dynamic tools, MCP connection
definitions and credentials. Imported resources remain inert text/data until
selected or used through their existing host features.

## Purpose

RabbitHole's Agent Profile is a versioned, editable contract for the whole VS Code
agent harness. It lets a team define a shared ontology, describe the intended
work stages and transitions, record constraints, and optionally bundle
non-secret Coding Agent settings. One profile can be active per workspace and is
used by RabbitHole and Agent Multiplexer model turns.

## Contract

- The portable file format is `rabbithole-agent-profile/v1`, stored as UTF-8
  JSON. Profiles are limited to 256 KiB.
- Agent Configuration profile IDs start with an ASCII letter or digit and
  contain at most 80 ASCII letters, digits, periods, underscores or hyphens.
  IDs are unique without regard to letter case within the Agent Configuration
  profile library. The same ID is used in saved recipes that reference the
  profile.
- Optional `runDefaults` contains booleans `allowEdits` and `allowCommands` for
  new Build runs. Missing fields default to `true`, including when loading an
  older v1 profile. These values preselect the normal run controls; they are not
  action authorization. RabbitHole still requires the ordinary run
  confirmation, commands remain subject to the configured executable allowlist
  and approval checks, and Plan mode remains read-only. Other hosts may retain
  their own explicit permission flags.
- Optional `worktreeManagement.backend` selects `inherit`, `local` or
  `database`. Missing values default to `inherit` for existing v1 profiles.
  Inherit follows the host's default storage selection. Local keeps task
  worktree files and task runtime/session state on the current machine.
  Database selects a database adapter already configured by the host. In VS
  Code, it uses the workspace's enabled Shared Database. In the portable
  JavaScript, Python and Rust Core SDKs, it selects the host-supplied
  `sessionStores.database`, `session_stores['database']` or
  `CoreOptions.session_stores['database']` adapter; the same validated
  preference can be used by host task-worktree managers. The headless Node CLI
  reads it from `--profile PATH` for Multiplexer task and factory runs, resolving
  the database backend through the CLI's separately configured Shared Database.
  Task-run approval identifies that database mode synchronizes regular task
  worktree files, including `.env` and untracked files, plus runtime/session
  state. Remove secrets or select local storage before approving when those
  files must stay local.
  An explicit `local` or `database` selection fails closed when the relevant
  host adapter is unavailable. The profile stores no endpoint, tenant,
  workspace ID or credential and cannot enable a connection or grant database
  access. Python and Rust hosts still supply their own CLI/runtime adapters.
- `ontology.terms` maps a stable concept ID and preferred term to zero or more
  aliases and a definition. A term label may not map to multiple concepts.
- `workflow.stages` describe stage intent and completion evidence.
  `workflow.transitions` refer to existing stage IDs and describe when planning
  may move between them. The workflow is semantic context, not an executable
  workflow definition.
- `constraints` contain stable IDs, `must` or `should` strength, scope, rule and
  optional rationale. They are sent as model guidance. Natural-language rules
  are not deterministic host enforcement.
- Optional `configuration.settings` contains a bounded snapshot of registered
  `codingagent.*` settings. Credential-bearing settings and inline URL
  credentials are omitted. Edit/command settings, command allowlists, command
  approval mode and shared-store settings are excluded from this snapshot.
  `runDefaults` is a separate profile preference and is never applied as a VS
  Code setting.
- `worktreeManagement` is also separate from the settings snapshot. It selects
  task worktree and task runtime/session persistence; the generic Core SDKs use
  it to select their session-store adapter. The headless Node CLI accepts the
  same preference with `--profile PATH` for Multiplexer task/factory runs and
  uses `--shared-storage PATH`, `RABBITHOLE_SHARED_STORAGE` or its private CLI
  default for database configuration. The task board's existing VS Code
  workspace storage mode remains controlled by Shared Database settings. Git
  worktree directories, refs, index data and commits stay local.
- Optional `resources` contains resource ID arrays for `skills`, `workflows`,
  `agents` and `tools`, subject to the overall profile size limit and per-ID
  validation.
  These are preferences for currently available resources, not enablement or
  permission grants. During a run, selected skills are added within existing
  skill limits and a selected agent is a fallback when no task/session agent is
  already chosen. Workflow and tool references are model guidance; their
  existing availability, enablement and approval rules remain in force.
- Loading a profile validates it into the editor without changing the active
  profile. Saving writes the profile JSON without activating it. The explicit
  **Activate profile** action validates and activates the current editor
  contents for the selected workspace, whether or not they have been saved.
  The active profile is retained in the extension's existing workspace-state
  memento, which is already covered by the generic configuration archive bridge.
- Included settings are not applied by loading the profile. The editor offers a
  separate reviewed action to apply supported settings to VS Code User or
  workspace settings. It cannot change excluded permission or approval values.
- The active profile's ontology, workflow and constraints are added to model
  context for both RabbitHole and Multiplexer runs. `runDefaults` preselects
  only RabbitHole's standard new-run controls; Multiplexer tasks retain their
  task-level permission settings. The extension does not run profile content,
  and the profile does not grant tool, file, command, network, or database
  capabilities. Its storage preference can only select an already configured
  host database adapter. Permission defaults remain subject to ordinary host checks.
- Agent Resources provides a multi-turn AI chat to create and refine profiles
  from an intent. The tool-free model request receives bounded chat/current
  draft data and bounded metadata for enabled resources; returned resource IDs
  are validated against that catalog. The generated profile opens as an
  unsaved draft in Agent Profile and activates only after the user explicitly
  chooses Activate profile.

## Editor and persistence

- A dedicated **Agent Profile** Activity Bar container hosts the ontology and
  harness profile editor.
- The editor supports new, load, save, save-as, explicit activation, term mapping, semantic stages,
  transitions, constraints, preferred resource references, task worktree
  storage selection, and optional configuration capture.
- Loading and saving use VS Code file dialogs. A profile loaded from a file may
  be edited and saved back during the same extension session; restored profile
  metadata is not trusted as an implicit write target after extension restart.
- The profile editor is a CSP-restricted webview. All file access, validation,
  setting capture and setting updates remain in the extension host.
- Imported profiles are data. They are not executed, and profile text is only
  sent to the model after the profile is active.
- Import/export supports AGF `.agf.yaml`, APS `.aps.tar.gz`, agentpk `.agent`,
  OAF `.zip`, AFPS `.afps` archives and RabbitHole JSON. Import treats archives
  as inert data, enforces 4 MiB compressed and expanded limits, rejects unsafe
  ZIP/TAR paths, verifies ZIP CRCs and agentpk SHA-256 entries, and never
  extracts or executes package content. YAML is parsed as data; JSON-compatible
  YAML is emitted for manifests.
- Import offers section-level merge into the current profile. Unselected
  sections remain unchanged; identity is always retained as package metadata.
  Export offers the same section selection. A `profile.json` sidecar in archive
  formats, an AGF metadata annotation, or the OAF `AGENTS.md` extension block
  preserves RabbitHole-only fields. Native external packages without that
  extension map identity and instructions/description; unavailable RabbitHole
  sections retain their normalized defaults.
- APS maps to `<id>/aps/agent.yaml` plus `<id>/profile.json` in the `.aps.tar.gz`.
  agentpk maps to a ZIP `.agent` with `manifest.yaml`, `profile.json`, and
  `checksums.sha256`. OAF ZIP exports `AGENTS.md`, `PACKAGE.yaml`, and the
  profile sidecar. AFPS ZIP exports `manifest.json`, `prompt.md`, and the
  sidecar. Resource IDs do not contain skill source or MCP connection data, so
  imports do not synthesize or activate those resources.

## Acceptance criteria

1. The extension contributes a dedicated Activity Bar view and a Command Palette
   command for opening it.
2. The editor can create and edit ontology aliases, workflow stages/transitions,
   scoped constraints and new-run permission defaults, then save and reload a
   portable JSON profile. A new profile defaults edits and commands to enabled.
3. Validation rejects malformed formats, duplicate IDs, ambiguous aliases,
   dangling workflow transitions, excessive sizes and invalid constraint
   strengths.
4. Explicitly activating a profile changes model context for RabbitHole and Multiplexer runs. Loading and saving alone do not change the active profile.
   Its run defaults preselect RabbitHole's new-run controls; Multiplexer tasks
   retain task-level permission settings. Defaults do not bypass run confirmation,
   command allowlists, approval checks, role ceilings, or Plan mode's read-only
   policy.
5. Optional configuration snapshots omit credentials and protected settings,
   including trusted desktop and workspace backend adapter module paths.
   Applying a snapshot requires a separate modal confirmation.
6. The profile editor can select inherited, local or configured database task
   worktree storage. Existing v1 profiles normalize to inherited storage, and
   task operations fail closed if database storage is selected without an
   enabled Shared Database.
7. Agent Resources can use AI chat to draft a valid profile and select only
   enabled catalog resources by ID; the user can review and edit it before
   saving. The request has no tools and resource selection does not enable
   resources or grant capabilities.
8. Configuration archive memento exchange retains the active profile without a
   new secret namespace, file inventory entry or external persistence service.
9. The VS Code Coding Agent and Agent Multiplexer workspace headers identify
   the active Agent Profile by name, or show `none`; headless CLI run and
   Multiplexer task invocations report a selected profile name and ID on stderr
   without corrupting JSONL stdout.

## Agent Resources ontology

The Agent Resources ontology uses `codingagentlib/agent-ontology-v1`: up to 500
stable concept IDs, preferred terms, aliases, definitions and optional acyclic
parent concepts. A label can map to only one concept. The JavaScript SDK exposes
normalization, lookup, term mapping and an MCP service adapter. VS Code renders
an editable mind map or list. The headless CLI can inspect or replace the
ontology and run a stdio MCP service exposing the `agent_ontology` tool and the
`rabbithole://agent-resources/ontology` resource. This resource ontology remains
separate from an Agent Configuration Profile's planning ontology.
