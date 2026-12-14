# Graphical RabbitHole configuration

Run `./rabbithole-config.sh` (or `./configrabbithole.sh`) from any directory.
The standalone native window uses the frame, system font, logo, colors and
navigation layout from `/development/lbi/tools/targetbuilder`. VS Code is needed
only for the optional editor application action, not for opening the wizard,
saving relay configuration or running connection tests.

Requires Rust/Cargo (first launch builds the egui desktop executable), Python
3.10+ with its standard library, and a graphical X11/Wayland session. Subsequent
launches reuse the Cargo build. No browser, Node server or VS Code webview hosts
the configuration UI. Set `PYTHON` to select another Python executable.
The launcher checks these prerequisites before building and explains when a
desktop session is unavailable. Build and native-window errors remain visible
above its final troubleshooting hint. Without a graphical session, use
`./configrabbithole.sh --cli`.

1. **Files & relay:** choose provider/model-hosting JSON paths with Browse or
   enter paths directly, and set the loopback HTTP relay origin. If no provider
   file exists, Load supplies the built-in provider presets without creating a
   file; edit or add a profile and choose Save to persist it. Existing files
   load without writes. If either path changes, reload
   before editing, testing or saving; the wizard blocks those actions until the
   new files are loaded. Reloading with edits open asks before discarding them.
   Defaults use `$XDG_CONFIG_HOME/architex-relay`.
2. **Provider:** choose a saved profile or add another from the OpenAI, Gemini,
   LiteLLM, Eden AI or OpenRouter presets. Rename and remove profiles, edit
   endpoint/model and enter a masked key. Up to 30 profiles are supported.
   Advertise the input types each profile supports (text is always included).
   LiteLLM also supports local/custom OpenAI-compatible endpoints without keys.
   Stored keys are retained only for the same provider/protocol/destination;
   changing the endpoint clears the form key and disables automatic reuse.
3. **Model parameters:** set output token limit, whether to send it, and temperature.
4. **Connection tests:** validate offline, send a real provider inference request
   using unsaved form values, or test the running relay using the editor's
   `/api/chat` JSON protocol. Tests are explicit and may incur usage charges.
   Validation and provider/relay outcomes remain visible inline on this page.
   Offline validation does not change files. Provider
   tests identify the profile/model tested; authentication, endpoint and quota
   HTTP failures suggest the corresponding next check. Results are tied to the
   settings used for the test and are marked stale when those settings change.
   The relay uses its currently loaded configuration; restart after saving.
   If it cannot be reached, start it from Relay process controls; HTTP errors
   or unreadable responses direct you to relay status and logs.
   These tests do not establish connectivity from an installed VS Code host.
5. **Save & editor:** save the selected active provider and profile list, retaining
   untouched saved credentials and the local model catalogue. Added and removed
   profiles are applied on save, with the currently selected profile becoming
   active. Profile choices show provider and model to distinguish similarly
   named profiles. Existing input routes are shown because they override the
   selected provider; clearing them requires a checkbox. The result shows the
   relay start/restart command. Save current relay edits before applying
   settings to VS Code. Optionally apply
   and verify editor settings with the installed RabbitHole configuration bridge;
   select its executable, profile and user directory here.
   The final step makes clear that saving does not start the relay. It offers
   to start the managed relay from the saved files or open its controls.

6. **Relay process:** optionally start, check, and stop a relay process independently of the configurator. It uses the selected relay origin and configuration files. Existing listeners are never adopted or stopped by this tab.
7. **Local Inference:** optionally start, check, and stop the pinned LFM3 local inference stack. Configure context/output tokens, CPU threads, request timeout, startup deadline and model port. Startup can build Lighter and download/load weights. The stack remains running after closing the configurator; stop it from this tab.
8. **Backup & Restore:** browse for or enter `.zip` / `.rho` archive paths and select the workspace folder. Inspect, create, or restore archives through the existing configmanager. Backups contain plaintext secrets, so configmanager rejects destinations inside the served repository/workspace and creates private files. Optional browser-origin and VS Code settings use the existing live bridges; the trusted browser helper opens only when requested. Inspect archives before restore, run a dry run, then explicitly acknowledge replacement. The existing configmanager validation and rollback behavior remains in force.
9. **Runtime Profiles:** interactively edit JSON profiles stored under the repository-root `profiles/` directory. These launch profiles are separate from VS Code Agent Harness Profiles. A profile lists a display name, description, approved programs and approved services; its JSON cannot provide shell commands or arbitrary service executables. The built-in `relay-surrealdb` profile starts the Relay and SurrealDB concurrently, deploys `profiles/surrealdb/schema.surql` after SurrealDB is healthy, and opens the current workspace in VS Code. Start and stop are explicit actions. Restored profile JSON stays inert until you choose Start profile. The profile library also lets recipes select one workflow from their resource bundle and reference fixed first-party MCP server IDs. **Start recipe MCP servers** routes through the selected VS Code user profile, asks for confirmation, and connects those first-party stdio servers through RabbitHole. Build the binaries first with the release commands in `mcp-server/README.md`. Recipe JSON cannot supply a command, endpoint or credentials. MCP connection metadata stays in VS Code global state and SecretStorage; tracker and code-host tokens are supplied per tool call. stdio processes run as the VS Code user's OS account for discovery and each tool call.

The SurrealDB service uses the pinned `surrealdb/surrealdb:v4.1.0` Docker image, local Docker context, loopback-only `127.0.0.1:8001`, and the persistent named volume `tlal-rabbithole-surrealdb`. Root credentials are generated once and stored privately at `$XDG_CONFIG_HOME/tlal-os/surrealdb/root.json` (default `~/.config/...`). This credentials file is included in ConfigManager backups; archives are plain ZIPs and may contain the administrator password. The Docker database volume is application data and is not included in the config archive.

In Runtime Profiles, enter a database username and password to create a database-scoped SurrealDB user token and copy it to the clipboard. Tokens last 30 days; use the same username and password to renew one. Each collaborator can paste their token into **RabbitHole: Configure Shared Database**; VS Code stores it in that user's SecretStorage. Collaborators use the same namespace, database, tenant ID and workspace ID. Task board records and task/worktree file partitions then use the same `workspace_record` schema in SurrealDB. Database users created by the wizard have the `EDITOR` role for that database, so they can edit all logical tenant/workspace records there; use separate databases for separate access boundaries. The built-in database service binds only to loopback. Other machines need a separately hosted HTTPS SurrealDB endpoint and database users provisioned for it.

The GUI stores private process ownership records and logs under
`$XDG_STATE_HOME/tlal-os/rabbithole-config` (default `~/.local/state/...`).
The tabs display process status, PID, and log path. Stop only targets a recorded
process group whose command and process start time match the saved launch. Local Inference
status follows the model-hosting readiness state after the launcher transfers
control to its relay process.

The sidebar separates the five-step relay setup from optional service and
archive tools. Setup pages show their current step, and the Previous/Next
controls stay within those five pages. The bottom status area shows the current
operation while it runs and keeps an unsaved-changes marker separate from
operation errors and results. Backup & Restore shows only options relevant to the
selected operation; restore replacement is enabled only after a successful dry
run for the current archive and bridge choices.

Each operation reports its own result in the status area. Network work runs in
background threads. Connection tests never save. Service starts are explicit actions in their own tabs.
Editor application selects relay transport, clears purpose/decision/reviewer/
judge overrides and disables handoff. It does not grant edit/command permissions.
The save and editor actions are separate: editor failure leaves saved relay files
available for retry. Restart the relay explicitly to load saved changes.

Keys travel to the Python bridge through private subprocess stdin, never argv,
and are saved by the existing relay store with mode 0600. The bridge does not
return stored keys to the GUI or echo upstream error bodies. Authenticated HTTP
redirects are rejected. The GUI adds no preference or credential storage of its
own. Existing configmanager coverage applies; for custom paths pass matching
`--config` and `--model-hosting-config` options to `configmanager.sh collect`.

## Terminal compatibility

```sh
./configrabbithole.sh --cli                      # former terminal wizard
./configrabbithole.sh --cli --no-vscode          # relay files only
./configrabbithole.sh --cli --vscode-profile 'My Profile'
./configrabbithole.sh --cli --config /private/relay/providers.json
./configrabbithole.sh --print-config --no-vscode
```

Existing nonempty argument lists still select the legacy CLI. `--print-config`
explicitly prints **unredacted API keys** from saved files and, unless
`--no-vscode` is supplied, editor SecretStorage. It performs no writes; keep any
redirected output private. The graphical interface never prints saved keys.
