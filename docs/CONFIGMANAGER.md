# Configuration ZIP backup and restore

`configmanager.sh` collects suite and RabbitHole configuration into one ZIP and
restores it without executing imported files. It requires Bash and Python 3.10+
with its standard SQLite/ZIP modules. No ZIP utility or Python package is needed.

The ZIP **contains plaintext API keys**. It is not encrypted. On POSIX systems the
archive and temporary credential files are mode `0600`; temporary directories are
private. Keep it in private/encrypted storage. The script refuses to create an
archive inside the served repository/workspace. It never uploads the archive or
prints credential values. On Windows, use an account-private directory with the
appropriate ACL; POSIX modes alone are not a Windows access-control guarantee.

## Collect one complete archive

From the repository root:

```sh
./configmanager.sh collect "$HOME/tlal-settings.config.zip" \
  --browser-origin http://127.0.0.1:8000 --vscode
./configmanager.sh inspect "$HOME/tlal-settings.config.zip"
```

Install/build the current RabbitHole extension first. Leave the intended VS Code
workspace/profile open and idle; `--vscode` uses its URI bridge and SecretStorage
API to export keys as portable data. `--code /path/to/code` and
`--vscode-user-dir /path/to/Code/User` select a custom installation; use
`--vscode-profile "Profile name"` for a named profile. The editor bridge captures
the active profile's global/workspace state and all open folders' settings.
Filesystem discovery also includes settings/keybindings/snippets under other
profile directories. It does not export other extensions' SecretStorage.

The command opens an origin-local helper in your default browser. When the suite
server is stopped, the manager temporarily serves only its trusted helper assets
on that origin's free port, so backend configuration can stay closed during
restore. It never starts a relay, agent or model. Use the browser profile whose suite
settings you want to back up. Repeat `--browser-origin` for every used suite origin
(different ports count as different origins). With `--no-open`, open the printed
helper URL manually in that profile. It is a temporary local capability, not an
API key. The helper tab reports completion and can be closed.

Before collecting raw desktop WebView storage, close the Tauri desktop app; its
private profile is captured from its application-data directory instead. Raw
WebView profiles are intended for the same platform/runtime, while browser
exchange uses a portable logical storage snapshot. Copying arbitrary browser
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
| Desktop | `com.bdug.tlalos` configuration, shared libraries, workspace rules, and known platform WebView localStorage/IndexedDB profile directories |
| VS Code | User/profile JSON settings, keybindings, snippets, RabbitHole private files; with `--vscode`, global/workspace/folder settings, mementos and portable provider keys |
| Browser origins | All localStorage and IndexedDB databases/stores/indexes/records for each requested origin; File/Blob, buffers, typed arrays, dates, maps/sets, BigInt and special numbers are preserved |
| Environment | Known suite/provider variables, including HF and SuiteDB credentials, Google search, common model API keys, relay URLs and SDK runtime settings; add custom names with `--env NAME` |
| Hugging Face login | `token` and `stored_tokens` under the selected HF home, plus a configured `HF_TOKEN_PATH`; model weights/cache contents are excluded. Use `--hf-home` for an explicit location |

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
source directories. Symlinks require selecting the resolved source explicitly.
The SuiteDB host config named by `SUITEDB_CONFIG` and its configured CA file are
also included. No shell file is sourced to discover variables or paths.

## Restore

Stop relay/Tauri hosts and agent runs before replacing file-backed configuration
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
size limits, destination scopes and symlinks are checked before writing. Unknown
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
`inspect` lists source scopes and member names without values. An archive cannot
choose arbitrary absolute restore destinations. Literal paths inside settings
and workspace-state keys are retained; review these when relocating a workspace.
For multiple browser origins, supply destination origins in archive order.

File replacements are atomic individually. An exception rolls back files already
changed, and each browser/editor exchange attempts its own rollback. Restoring
multiple applications is not a distributed transaction or power-loss-atomic
operation: retain the archive and retry a failed surface after fixing its cause.
No credentials are retransmitted to a model provider during restore.
Archives are bounded to 512 MiB uncompressed and 20,000 members; editor exchange
requests are bounded to 64 MiB. Oversized or unsupported storage fails explicitly
rather than producing a silently incomplete backup.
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
