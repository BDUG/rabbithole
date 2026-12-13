# RabbitHole profile library

ConfigManager's **Profile library and recipes** section manages all portable
RabbitHole profile data here. These JSON documents remain inert when listed,
saved, backed up or restored. Select a recipe to inspect its profile IDs and
chosen workflow. Recipe MCP server IDs are host-defined references; the explicit
**Start recipe MCP servers** action connects those first-party servers through
the VS Code extension. The **Select recipe runtime profile** action loads only
its runtime choice into the Runtime Profiles controls. Resource import, Agent
Profile activation and service startup remain explicit actions in their owning
interfaces.

## Profile types

- `resources/*.json` uses `rabbithole-resource-profile/v1` and packages reusable
  skill, agent persona and workflow content. It contains no MCP connection
  credentials or dynamic tool definitions. VS Code Agent Resources and the
  Coding Agent Client can export workflow definitions in this format for the
  Configurator library.
- `agent-configurations/*.json` uses `rabbithole-agent-profile/v1` and stores
  harness guidance, preferred resource IDs, run permission defaults and
  worktree storage selection. `configuration.settings` snapshots must contain
  only non-secret supported settings.
- `*.json` at this directory's root uses
  `rabbithole-runtime-profile/v1` and selects only host-defined programs and
  services. Starting a runtime profile requires the explicit Start action.
- `recipes/*.json` uses `rabbithole-profile-recipe/v1` and references one
  resource, a workflow ID contained in that resource, an Agent Configuration
  and a runtime profile. An optional `mcpServers` array selects host-defined
  server IDs. Configurator checks all four profile references and restricts MCP
  IDs to supported first-party servers. A recipe does not activate or import
  any referenced profile.

Run `node scripts/verify-agent-resource-pairs.cjs` to confirm that every
bundled Agent Profile matches the skills, personas and workflows in its recipe
resource pack and selects a workflow from that pack. The check is also included
in `node scripts/verify-suite.cjs`. Tool references are checked as Agent Profile
IDs because resource packs do not contain tool definitions.

## Recipes

### Standard Local Coding Agent

`recipes/standard-local.recipe.json` composes the standard local resource pack,
Agent Configuration and runtime profiles. Its resource IDs include every bundled
skill, persona and workflow. An empty tool preference list adds no tool guidance
and does not select or enable host tools. File edits and command execution
default to enabled, task worktree/session storage stays local, and the runtime
profile opens VS Code without starting a database or managed service.

### Team Coding Agent · SurrealDB

`recipes/team-surrealdb.recipe.json` composes the `team-coding` resource pack,
Agent Configuration and runtime profiles. Its Agent Configuration resource
IDs cover every skill, persona and workflow in that pack, within the Agent
Profile reference limits. Resource packs do not package tools. This team profile has an empty tool
preference list, which adds no tool guidance and does not select or enable host
tools. Tool availability, edit and command permissions, and approvals remain
controlled by VS Code. The Agent Configuration selects the maximum supported references
(4 agents, 8 skills, 8 workflows), enables file edits and command execution,
and selects database-backed task storage. The
runtime profile starts the RabbitHole relay and local SurrealDB service, then
opens VS Code. Configure each collaborator's database token through the normal
VS Code Shared Database setup; credentials are never stored in these files.

The host still enforces run confirmation, command allowlists, approvals, Plan
mode restrictions and configured database availability. Profile defaults do
not bypass those controls.

### Feature Delivery

`recipes/feature-delivery.recipe.json` pairs the feature-delivery resource pack and Agent Configuration with the local VS Code runtime. It includes feature scoping, implementation, and verification skills; planner, implementer, and reviewer personas; a native staged workflow; and read, search, edit, diff, and command tool references.

### Bug Fix

`recipes/bug-fix.recipe.json` composes reproduction, root-cause, and regression-check resources with triager, fixer, and reviewer personas. Its workflow keeps reproduction and diagnosis ahead of edits, then requires regression evidence.

### Security Review

`recipes/security-review.recipe.json` selects read-only defaults and read/search/diff/code-reference tools. Its analyst and reviewer personas validate concrete findings against current source before reporting. It shares the local VS Code runtime, with its read-only MCP connection available only after the explicit start action.

### Documentation Maintenance

`recipes/docs-maintenance.recipe.json` combines source tracing, documentation consistency, and verification guidance with researcher, writer, and reviewer personas. The workflow traces claims before edits, reviews claims against source, then checks links and examples.

The four focused recipes list native RabbitHole tool IDs in Agent Configuration resource preferences. Those IDs add prompt guidance only; they do not filter available tools or grant capability. Native tool availability, edit and command permissions, approval gates, and review remain controlled by the active host. Resource profile import, Agent Configuration activation, and runtime startup are separate explicit actions. The selected skills, personas, and workflows are packaged in each matching resource profile; native tools are not bundled or installed by recipes.

Feature Delivery and Bug Fix also select `suite-task-trackers`; all four
focused recipes select the read-only `suite-code-hosting` server. In the native
Configurator, select a saved recipe and choose **Start recipe MCP servers**.
The action routes through the matching VS Code user profile, asks for approval,
and connects only the first-party binaries named by those IDs. Build them first
with the commands in [the MCP server guide](../mcp-server/README.md). Their
metadata and tool discovery state use the existing extension global state and
SecretStorage owners. The server binaries need no saved credentials: tracker
and code-host tokens are supplied for each tool call. stdio processes run as
the VS Code user's OS account during tool discovery and tool calls; this is not
a sandbox. Recipes cannot carry arbitrary command lines, endpoints, headers or
credentials. Other user-configured and hosted MCP connections remain managed
through Agent Resources. During agent runs, an MCP tool call also requires the
run's command permission and a separate confirmation for that call. Starting a
recipe connection only discovers its tool names; it does not call provider APIs.
