# Configuration ZIP backup and restore

`configmanager.sh` collects suite and RabbitHole configuration into one ZIP and
restores it without executing imported files. It requires Bash and Python 3.10+
with its standard SQLite/ZIP modules. No ZIP utility or Python package is needed.
For encrypted archives, install the `age` CLI; `.age` files contain the same
versioned ZIP encrypted to an age recipient. Existing `.zip` and `.rho` archives
remain plaintext for compatibility.

Plain `.zip` and `.rho` archives **contain plaintext API keys**. For encrypted
backups, use an `.age` archive as shown below. On POSIX systems archive and
temporary files are mode `0600`; temporary directories are private. The script
refuses to create an archive inside the served repository/workspace. It never
uploads the archive or prints credential values. On Windows, ConfigManager sets
private ACLs on its temporary credential files, archives, rollback journals and
manager-owned staging directories, granting access only to the current user and
SYSTEM. It leaves user-selected destination parent directories unchanged and
fails closed if the Windows ACL tools cannot secure a private artifact. Windows
directory-entry flush durability is unavailable in the current implementation,
so sudden power loss may leave a completed replacement or recovery deletion
less durable than on POSIX.

## Collect one complete archive

From the repository root:

```sh
./configmanager.sh collect "$HOME/tlal-settings.config.zip" \
  --browser-origin http://127.0.0.1:8000 --vscode
./configmanager.sh inspect "$HOME/tlal-settings.config.zip"
```

Inspect output shows scope names but redacts the original absolute directory paths.
Those paths are descriptive archive metadata and are not used as restore targets.

For encryption, generate an age identity and keep it private. Copy the public
`age1…` recipient printed during key generation:

```sh
mkdir -p "$HOME/.config/age"
age-keygen -o "$HOME/.config/age/configmanager.txt"
./configmanager.sh collect "$HOME/tlal-settings.config.age" \
  --age-recipient age1your-public-recipient
./configmanager.sh inspect "$HOME/tlal-settings.config.age" \
  --age-identity "$HOME/.config/age/configmanager.txt"
./configmanager.sh restore "$HOME/tlal-settings.config.age" --dry-run \
  --age-identity "$HOME/.config/age/configmanager.txt"
```

For a team archive, repeat `--age-recipient` for each public recipient. Any
matching private identity can decrypt the archive.

Keep the private identity separate from the archive and protect it with private
filesystem permissions. The recipient is public and may be shared with the
backup creator. ConfigManager never accepts the private key contents on its
command line. Encrypted archives require `age` for inspect and restore. Use a
current age client on every machine; post-quantum recipients require age v1.3 or
newer, and age v1.4 `age-keygen` creates post-quantum keys by default. Older
clients may be unable to decrypt those archives. When creating a team archive,
all native recipients must use compatible key families: age cannot combine
classic X25519 and post-quantum recipients in one archive. Keep the matching
private identities and a compatible age client available for recovery.

Install/build the current RabbitHole extension first. Leave the intended VS Code
workspace/profile open and idle; `--vscode` uses its URI bridge and SecretStorage
API to export keys as portable data. `--code /path/to/code` and
`--vscode-user-dir /path/to/Code/User` select a custom installation; use
`--vscode-profile "Profile name"` for a named profile. The editor bridge captures
the active profile's global/workspace state and all open folders' settings.
Filesystem discovery also includes settings/keybindings/snippets/tasks/MCP
declarations, prompts, chat language models and extension manifests under other
profile directories. A sanitized projection of `globalStorage/storage.json`
captures custom profile names/icons/default flags and repo or explicitly selected
workspace associations. It excludes machine IDs, recent workspaces and
window/session state. Associations are remapped when their workspace was included
as the repository or an explicit `--workspace` scope. It does not export other
extensions' SecretStorage. ConfigManager also archives a path-free list of
installed extension IDs and versions from the shared extension manifest. Use
`--vscode-extensions-dir` for a nonstandard extensions directory. `inspect` and
restore output include the list for manual installation; extension files are
never copied or installed.

Named-profile files and registry metadata are restored under the archived local
profile IDs. Profile locations are rebased to the destination User directory;
associations for archived repository/selected-workspace paths are remapped to
their restore roots. Other workspace associations remain untouched. Existing
target metadata such as telemetry and recent-window state is retained but never
copied from the source archive. Stop VS Code before restore. ConfigManager does
not create or rename profiles or install extensions. Exported `.code-profile`
files can be archived through explicit `--include` and restored as inert data;
review and import them in VS Code's Profiles editor.

The command opens an origin-local helper in your default browser. When the suite
server is stopped, the manager temporarily serves only its trusted helper assets
on that origin's free port, so backend configuration can stay closed during
restore. It never starts a relay, agent or model. Use the browser profile whose suite
settings you want to back up. Repeat `--browser-origin` for every used suite origin
(different ports count as different origins). With `--no-open`, open the printed
helper URL manually in that profile, once per origin. Browser restore snapshots
the previous storage and applies the archived state in the same exchange, so
each origin needs one helper visit. It is a temporary local capability, not an
API key. The helper tab reports completion and can be closed.

Browser exchange uses a portable logical snapshot of the selected suite origin's
localStorage and IndexedDB. Tab-scoped `sessionStorage`, including unsaved
notebook recovery drafts, is intentionally excluded. Copying arbitrary browser
profile files is deliberately avoided so other websites' data is not collected.

If browser/editor flags are omitted, file-based settings, environment credentials
and server API keys are still captured. The archive's coverage explicitly reports
that browser origins and editor SecretStorage were not requested. A files-only
archive must not be described as including those surfaces.

## Included configuration

| Surface | Captured data |
| --- | --- |
| Relay | Provider profiles and keys, image-provider keys, search keys, allowed origins, server settings, local model catalogue/input routes |
| Custom relay paths | `--config`, `--search-config`, `--server-config`, `--model-hosting-config`, `--skills-db`; known file/state paths referenced by saved server settings |
| User libraries | Shared/workspace skills, workflows, tool and script libraries; SQLite backup includes committed WAL and excludes raw sidecars |
| SDK/workspaces | `.env*`, `config.toml`, `.vscode`, `.code-workspace`, rules and skill/agent/workflow directories actually used by RabbitHole, including its alternate workspace conventions |
| VS Code | Default/named-profile settings, keybindings, tasks, MCP, prompts, chat language models, snippets, per-profile extension manifests, path-free installed extension recommendations, profile registry metadata, and mapped workspace associations; with `--vscode`, global/workspace/folder settings, mementos and eligible portable provider keys |
| Browser origins | All localStorage and IndexedDB databases/stores/indexes/records for each requested origin; File/Blob, buffers, typed arrays, dates, maps/sets, BigInt and special numbers are preserved |
| Environment | Known suite/provider variables, including AWS Bedrock access key, secret key and session token; HF and SuiteDB credentials; Google search; common model API keys; relay URLs and SDK runtime settings. Add custom names with `--env NAME` |
| Hugging Face login | `token` and `stored_tokens` under the selected HF home, plus a configured `HF_TOKEN_PATH`; model weights/cache contents are excluded. Use `--hf-home` for an explicit location |

## Profile support and boundaries

The archive supports these profile data families:

- **RabbitHole/TLAL workspace profiles:** runtime profiles in `profiles/*.json`,
  resource profiles, Agent Configuration profiles, recipe profiles and checked-in
  `.surql` schemas. They restore as inert files; ConfigManager never starts a
  service or evaluates profile content.
- **Relay provider profiles:** provider entries and their keys in the discovered
  relay configuration JSON.
- **VS Code profiles:** default and named-profile settings, keybindings, tasks,
  MCP declarations, snippets, prompts, chat language models, extension manifests,
  custom profile names, and mapped repository/selected-workspace associations.
  Machine IDs and recent/window state are excluded from the archive. With `--vscode`, the
  selected running profile's extension state and eligible SecretStorage values
  also use the editor bridge. A path-free default extension ID/version list is
  included in `inspect` and restore output for manual installation; extension
  binaries are never transferred.
  ConfigManager restores named-profile files under
  their archived local IDs and rebases metadata on restore, but cannot create or
  rename profiles, or install extension binaries. A `.code-profile` file can be
  included as an explicitly selected custom file and restored as inert data; it
  is never interpreted by ConfigManager. Use VS Code's profile import/export flow
  to review and create a profile from that file.
- **Browser profiles:** select each suite origin with `--browser-origin` and open
  the helper in the browser profile to capture. This covers that origin's
  localStorage and IndexedDB, including co-located suite documents. It does not
  capture browser accounts, cookies, extensions or other origins. SessionStorage
  is transient and excluded. Restore replaces localStorage keys and IndexedDB
  records with the captured snapshot. Database shells absent from the archive
  remain empty because browsers cannot cancel a blocked database deletion.

Installed VS Code extension binaries, editor/browser caches, unrelated
applications' profiles, and whole browser user-data directories are outside the
archive. For a non-default VS Code user-data directory or a supported VS Code
fork, select its `User` directory with `--vscode-user-dir` and shared extension
directory with `--vscode-extensions-dir`; profile files can still be restored as
data, while the live SecretStorage bridge requires the
RabbitHole extension in the selected editor.

File-based projects, sessions, model weights, installed virtual environments,
dependency caches and unrelated application profiles are not collected. Browser
and desktop WebView storage can contain app documents/virtual-disk data co-located
with preferences; those origin/profile stores are captured together rather than
silently removing records. Browser cyclic/unsupported structured-clone values
fail the exchange instead of being silently dropped.

Discover without reading values into terminal output:

```sh
./configmanager.sh list
./configmanager.sh collect "$HOME/custom.config.zip" \
  --config /private/relay/providers.json \
  --workspace /path/to/another/workspace \
  --include extra-service=/private/service-settings \
  --env MY_MODEL_API_KEY
```

`--include NAME=/path` includes a custom configuration file or directory. It is
explicit host authorization, so select configuration rather than whole home or
source directories. For an exported VS Code profile, use
`--include vscode-profile=/path/to/team.code-profile`; restore it as inert data
with `--map extra-vscode-profile=/destination/directory`, then import it through
VS Code's Profiles editor. Symlinks require selecting the resolved source explicitly.
The SuiteDB host config named by `SUITEDB_CONFIG` and its configured CA file are
also included. No shell file is sourced to discover variables or paths.

## Restore

Stop relay hosts and agent runs before replacing file-backed configuration
and libraries. Close app tabs that hold IndexedDB connections. For `--vscode`,
leave the destination editor workspace/profile open and idle and close unsaved
settings editors. The manager can serve the browser helper while the relay stays
stopped. Restart the normal relay afterward so in-memory settings reload.

```sh
./configmanager.sh restore "$HOME/tlal-settings.config.zip" --dry-run \
  --browser-origin http://127.0.0.1:8000 --vscode
./configmanager.sh restore "$HOME/tlal-settings.config.zip" --overwrite \
  --browser-origin http://127.0.0.1:8000 --vscode
```

Existing files require `--overwrite`. ZIP member paths, duplicate entries, hashes,
size limits, destination scopes and symlinks are checked before writing. The
uncompressed archive and aggregate restore rollback snapshot are each limited to
512 MiB. Unknown
repository-code destinations are rejected. Import does not start models, install
dependencies, run workflows, or run an agent. Owner execute bits on archived rule
helper files are retained; group/other permissions are not restored.

Environment variables are restored as quoted data in
`$XDG_CONFIG_HOME/tlal-os/restored-environment.env` (normally
`~/.config/tlal-os/restored-environment.env`). A child script cannot update its
parent shell. Review this file, then explicitly load it when desired:

```sh
set -a
. "$HOME/.config/tlal-os/restored-environment.env"
set +a
```

Keep this private file outside served content. Original `.env` files are restored
as bytes and are never executed automatically.

For another checkout/home, use `--root`, `--home`, and repeat `--workspace` in the
same order. Default user directories are resolved for the destination account.
Custom paths require equivalent explicit options or `--map SCOPE=/new/directory`;
`inspect` lists scope and member names without absolute source paths or values.
An archive cannot choose arbitrary absolute restore destinations. Literal paths inside settings
and workspace-state keys are retained; review these when relocating a workspace.
For multiple browser origins, supply destination origins in archive order.

Custom `XDG_CONFIG_HOME` and `XDG_DATA_HOME` values are captured in the quoted
environment file for review. When restoring to nondefault roots, map the
`user-config` and `user-local` scopes explicitly; the archived path values never
select restore destinations.

File replacements are atomic individually. Before restore, requested editor and
browser bridges snapshot their current state. An exception rolls back files and
successfully imported bridge surfaces in reverse order, and reports when
rollback is incomplete. Before filesystem changes, ConfigManager stages the
original files and modes in private recovery journals under
`$XDG_CONFIG_HOME/tlal-os/configmanager/restore-transactions` (normally
`~/.config/tlal-os/configmanager/restore-transactions`). These temporary
journals can contain credentials. If the process or machine stops before the
restore commits, the next restore checks backup hashes and rolls back its
filesystem changes; use the same `--home`, `--map`, and other destination
options so the original destinations can be validated. Committed journals are cleaned up on
the next restore. This recovery does not make browser and editor bridge changes
atomic with filesystem changes, so inspect those live surfaces after an
unexpected shutdown and retry the restore if needed. Keep the original archive
until the restore has finished successfully.
On POSIX, file metadata and destination directory changes are flushed before the
recovery journal is discarded. Windows does not currently provide that
directory-entry durability guarantee.
Restores using the same user configuration directory are serialized. A dry run
does not recover or alter a pending transaction; it asks you to run a normal
restore first so the interrupted operation can be recovered.
No credentials are retransmitted to a model provider during restore.
Archives are bounded to 512 MiB uncompressed, 576 MiB compressed, 20,000 ZIP
members including the manifest, a 32 MiB central directory, and a 16 MiB
manifest. These limits are checked before parsing archive entries or loading
the manifest. Encrypted archives allow up to 1 MiB of age envelope overhead.
Editor exchange requests are bounded to 64 MiB. Oversized or unsupported storage
fails explicitly rather than producing a silently incomplete backup.
Browser restore clears/repopulates each archived store transactionally. Schema
changes use cancellable upgrades, never queued database deletion; an existing
database version may increase rather than decrease. Close other app connections
for schema upgrades. Unarchived origin keys/databases remain intact.

## Maintenance and verification

Repository agents must use
[configmanager-maintenance](../.agents/skills/configmanager-maintenance/SKILL.md)
when changing configuration. `AGENTS.md` requires it, and the suite gate includes
`scripts/verify-configmanager.cjs`. A source fingerprint inventory detects changed
or new persistence owners and editor configuration declarations; agents must
review coverage before updating its baseline.

```sh
./configmanager.sh check-inventory
# After reviewing and updating inventory/bridges/tests:
./configmanager.sh refresh-inventory
node scripts/verify-configmanager.cjs
NODE_PATH=/path/to/playwright-core/node_modules \
  CHROMIUM_PATH=/path/to/chrome node scripts/verify-configmanager-browser.cjs
env -u SNAP -u SNAP_REVISION \
  CODINGAGENT_HOST_TEST_MODULE=configmanager-editor-host.cjs \
  VSCODE_EXECUTABLE=/path/to/code \
  node codingagentlib/vscode/scripts/test-editor-host.cjs
```

Tests use fixture secrets and disposable homes/profiles, never the real user's
settings. Current evidence is in [the status report](../specs/APPS-STATUS-REPORT.md).
Linux x64 Chrome/VS Code checks do not establish other platform WebView portability.

The [local inference launcher](LOCALRELAYINFERENCE.md) offers a named archive
before adapting relay/editor settings. Its private `localrelayinference.json` report
is collected alongside the selected provider configuration (including custom paths).

RabbitHole saved web result elements live in globalState `webResultElements`
(provider ID -> version/origin/CSS selector). The existing editor memento bridge
exports/restores this map; no new secret namespace or filesystem mapping is needed.
