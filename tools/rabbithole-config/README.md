# RabbitHole native configuration wizard

Launch `../../rabbithole-config.sh`; see [operator guide](../../docs/CONFIGRABBITHOLE.md).
The egui frame/theme and embedded brand assets are adapted from
`/development/lbi/tools/targetbuilder`; this tool has no runtime dependency on
that checkout. Font licensing is included under `assets/`.

`src/main.rs` owns transient form/navigation state and a background stdio worker.
`src/theme.rs` holds the TargetBuilder theme. The Python standard-library bridge
`../../scripts/rabbithole_config_backend.py` reuses relay validation/protocols,
private file storage and the optional editor exchange. JSON requests/response
travel only over child stdin/stdout. Saved keys are not returned to the GUI.

The Runtime Profiles page also manages the inert profile library under
`../../profiles/`: resource bundles, Agent Configuration profiles, runtime
profiles, and recipes that select a resource, workflow, Agent Configuration,
runtime profile, and optional first-party MCP server IDs. Recipes do not import
resources or activate harness guidance. In the recipe editor, choose **Start
recipe MCP servers** to ask the VS Code extension to connect the selected
first-party servers. Their checked-in release binaries must be built first.
The action is explicit and confirms the local programs before launch; connection
metadata and credentials stay in VS Code global state and SecretStorage.
Choose recipe references from the saved resource, Agent Configuration, and
runtime profiles; the workflow picker follows the selected resource. Save stays
disabled until all four references resolve. The managed profile editor labels
saved documents and drafts, warns before replacing unsaved edits, and shows a JSON
error before enabling Save again. The saved library loads after the initial
configuration read, and managed profile or recipe saves wait for it so existing
IDs can be checked.
Saving with an ID already used by another document asks before replacing it.
Removing a provider profile also asks first and stays a draft change until the
configuration is saved.
Changing a resource profile keeps the current workflow selection and prompts you
to choose a replacement if that workflow is unavailable. Refreshing the library
preserves editor drafts; switching documents or starting a new runtime profile
asks before discarding unsaved edits.
The Coding Agent Client's Agent workflow designer can export a one-workflow resource
profile. Place that JSON under `profiles/resources/` and refresh this library to
make its workflow selectable in a recipe.
Feature Delivery and Bug Fix use the read-only code-host and task-tracker MCP
servers; Security Review and Documentation Maintenance use code-host MCP.
**Standard Local Coding Agent** keeps task data local with edit and command
defaults enabled. **Team Coding Agent · SurrealDB** selects maximum Agent
Configuration references (4 agents, 8 skills, 8 workflows), enables both
defaults, selects database-backed task storage and starts the local SurrealDB
runtime. Collaborators configure database credentials through VS Code
SecretStorage.

Build: `cargo build --locked --manifest-path tools/rabbithole-config/Cargo.toml`.
Backend tests: `PYTHONPATH=scripts python3 -m unittest scripts.test_rabbithole_config_backend`.
