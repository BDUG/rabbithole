# Local relay and Hugging Face LFM3 inference

Run from this checkout:

```bash
./localrelayinference.sh
```

The launcher first asks `Back up configuration and API keys via configmanager.sh? [y/N]`.
Answer **yes** to receive a second prompt for the backup name, for example
`before-local-inference`. It creates `before-local-inference.zip` through
`configmanager.sh` before changing settings. No/Enter/EOF skips the optional backup.
Names are literal filenames, not shell commands; existing archives are never overwritten.
Backup failure stops setup. Archives contain plaintext credentials: keep them private.
Coverage is the suite and RabbitHole only; unrelated applications and model weights
are excluded. See [configuration backup and restore](CONFIGMANAGER.md).
Browser origins must be accessible through the backup helper; use repeated
`--backup-browser-origin` for additional origins. `--backup-no-browser` explicitly
omits browser data; it was used in the isolated editor qualification below.

In an interactive terminal, startup shows the pinned model's **262,144-token**
maximum (input plus output) and asks for **total context tokens**, **output tokens**, then **CPU threads**.
The suggestions are **256 total**, **64 output** (leaving **192 input**), and
**4 threads**. Enter/EOF accepts each suggestion. Noninteractive runs use these
defaults too. Invalid values are prompted again before settings change.
Each explicitly supplied CLI value skips its own prompt. Output must be smaller
than total context (at least one input token remains); threads accept 1–128.

This conservative CPU preset targets roughly one to two minutes for small prompts
on the measured Intel Core Ultra 9 185H / 30 GiB RAM machine, using **4 threads**
and a **120-second request timeout**. This is a tuning starting point, not a latency
guarantee: timeout can mean failure, and output may stop at the token limit. Model
loading/download time is separate. Contention, temperature and actual token counts
change latency. The startup console prints both the suggestion and model maximum.
A live pinned-backend request with 192 input + 64 output tokens took **103.17
seconds** on this machine; 126 input + 32 output took **59.68 seconds**. These
counting responses hit their output limit. See the [measurement details](../specs/APPS-STATUS-REPORT.md#cpu-latency-startup-preset--2026-11-29).

Set all three values directly to skip their prompts:

```bash
# Suggested one-to-two-minute starting point:
./localrelayinference.sh --context-tokens 256 --max-tokens 64 --threads 4 --request-timeout 120

# Smaller starting point for roughly a minute:
./localrelayinference.sh --context-tokens 128 --max-tokens 32 --threads 4 --request-timeout 60

# Explicit larger context for editor requests; allow a longer wait:
./localrelayinference.sh --context-tokens 32768 --max-tokens 512 --threads 4 --request-timeout 1800
```

Explicitly raising output without specifying context preserves 192 input tokens
and expands the suggested total accordingly. Changing a capacity limit does not
speed up an otherwise identical request; these defaults bound the work admitted.

`--max-input-tokens` remains available for an input-only limit; it cannot be
combined with `--context-tokens`. The terminal announces download/cache preparation
and loading, forwards sanitized native model startup logs (including any download
progress the host emits), and prints when loading completes. Cached files are
reused; the host may combine download and loading without separate progress events.
The waiting message is not a download percentage. Large context limits can require
more memory and CPU time.

Install Python 3, VS Code with the current RabbitHole extension from this checkout,
and either a trusted LFM3-capable `lighter-serve` or git and a Rust/Cargo toolchain.
Build/install the extension using [its packaging instructions](../codingagentlib/vscode/README.md).
An older extension without the `configure` exchange will fail the bridge preflight.
The default build checks out Lighter source revision
`713be12816b52ee65d399148151d6a7d8ede8d94` from BDUG/Lighter and builds
`lighter-serve` with `--locked --release --no-default-features --features server`.
An explicitly supplied/PATH binary is trusted by the operator, not revision-attested.
LFM3 weights are downloaded through the host's Hugging Face cache on first start:
`LiquidAI/LFM3-1.7B`, revision `1da06bec6a819da10b54c67e5c90972b46d81871`.
Allow several GB of disk and RAM plus build space. The reference implementation
runs on CPU and accepts **text only**. Large coding requests can be slow;
this check establishes local inference, not coding quality or production throughput.

The owned relay binds `127.0.0.1`, serves the apps, and starts the pinned model.
Default and text routing select `local-lfm3-17b` after model readiness; other
catalogue entries and non-text overrides are retained. Existing provider keys stay
in place. RabbitHole global settings and any existing workspace/folder overrides
are adapted through its private editor bridge and effective values are verified.
Tool execution permissions, SecretStorage and agent state are preserved.
Explicit purpose/reviewer/decision/judge and handoff endpoints are cleared so they
cannot bypass the local route; decision/review modes themselves remain unchanged.
Research configuration remains unchanged and can still use its configured services.

The terminal prints a request ID, received request size/message count, inference
start, a waiting status every 15 seconds, and completion or failure with elapsed
time. These summaries omit prompt contents and credentials. Waiting indicates an
outstanding provider request; it does not measure token progress.

Keep the terminal open. **Ctrl-C** or SIGTERM stops the owned relay and model.
An occupied relay port fails setup; the launcher never takes over another relay.
Settings persist after shutdown, so restart the launcher or restore the backup
before using the stopped endpoint. Failed model loading retains the previous routes.
Logs and the launch report are private files beside the provider configuration;
the report records actual ports, model, routes, command and effective
editor settings with recognized credential fields redacted. Treat free-text settings
and an optional test-prompt response as private data.

For a quick real CPU smoke check with an existing binary:

```bash
./localrelayinference.sh --backup no \
  --lighter-executable /path/to/lighter-serve \
  --max-input-tokens 128 --max-tokens 32 \
  --test-prompt 'What is 2 + 2? Answer briefly.'
```

For unattended backup, use `--backup yes --backup-name before-local-inference`.
Use `--vscode-user-dir` / `--vscode-profile` to select the intended editor profile.
`--no-vscode` is an explicit headless mode and skips editor adaptation/backup.
The suite/SDK clients use the resulting relay `/api/chat`; their host must supply
that HTTP transport. The launcher does not reconfigure arbitrary Python/Rust/Node programs.

## Every launcher parameter

Paths below follow XDG variables when defined; otherwise the shown home defaults.
`--help` prints the executable interface. `LIGHTER_EXECUTABLE` is the environment
fallback before PATH; Hugging Face uses its standard cache/auth environment.

| Parameter | Default / meaning |
| --- | --- |
| `--backup` | `ask`; choices `ask`, `yes`, `no` |
| `--backup-name` | Prompt after yes; filename with optional `.zip` suffix |
| `--backup-dir` | `~/.local/state/tlal-os/config-backups` |
| `--backup-no-browser` | False; explicitly omit browser snapshot |
| `--backup-browser-origin` | Repeatable; otherwise relay origin (`8000` when `--port 0`) |
| `--lighter-executable` | Explicit trusted binary, then environment/PATH, otherwise pinned build |
| `--lighter-cache` | `~/.cache/tlal-os/lighter/<source-revision>` build storage |
| `--port` | `8000`; relay port, `0` chooses ephemeral, range 0–65535 |
| `--model-port` | `0`; loopback model port, range 0–65535 |
| `--context-tokens` | Interactive suggestion `256`, also used noninteractively; total input + output capacity, maximum `262144` |
| `--max-input-tokens` | Input-only alternative; auto: chosen total context minus output limit |
| `--max-tokens` | Interactive prompt, default `64`; 1–4096 output tokens, below total context |
| `--request-timeout` | `120` seconds; 5–1800, model and editor inference |
| `--startup-timeout` | `1800` seconds; 1–1800, model download/load readiness |
| `--threads` | Interactive prompt, default `4`; 1–128, child `RAYON_NUM_THREADS` |
| `--config` | `~/.config/architex-relay/providers.json` |
| `--search-config` | `~/.config/reportix/search.json` |
| `--server-config` | `server-settings.json` beside provider config |
| `--model-hosting-config` | `model-hosting.json` beside provider config |
| `--workspace` | Current directory; must exist; agent/workflow/backup workspace |
| `--report` | `localrelayinference.json` beside provider config; log uses `.log` |
| `--code` | `code`; trusted editor CLI path/name |
| `--vscode-user-dir` | Platform VS Code user-data directory |
| `--vscode-profile` | Active/default profile unless explicitly named |
| `--bridge-timeout` | `120` seconds; private editor exchange deadline |
| `--no-vscode` | False; explicitly skip editor integration |
| `--online-skills` | False; default `--skills-offline`, opt in to index refresh |
| `--test-prompt` | None; optional real `/api/chat` request, response recorded privately |
| `--once` | False; configure/check then stop owned services immediately |

## Every adapted RabbitHole parameter

Each name has the `codingagent.` prefix. `origin` is the actual loopback relay URL.
All 13 values are verified through the editor API, including effective
workspace/folder overrides. Current saved routes apply to each request without a
revision handshake.

| Parameter | Applied value |
| --- | --- |
| `transport` | `relay` |
| `endpoint` | `origin/api/chat` |
| `model` | `server-routing` |
| `webProvider` | Empty; disable the manual-web override |
| `inputModalities` | `["text"]` |
| `requestTimeoutSeconds` | `--request-timeout` |
| `purposeModels` | `{}` |
| `decisionModel` | `{}` |
| `reviewerModel` | `{}` |
| `judgeModel` | `{}` |
| `handoffMode` | `off` |
| `handoffContinuation` | `{}` |
| `handoffDetector` | `{}` |

## Actual VS Code screenshots

Captured in VS Code 1.147.0 on Linux with the RabbitHole development extension,
a disposable user profile/workspace and fixture credentials. These are actual
Electron editor screenshots, not mockups. The fixture used relay port 43115,
128 input / 32 output tokens and a supplied pinned Lighter binary; production
defaults are listed above. Theme/font settings visible in the first screenshot
were applied only by the screenshot fixture, not by the launcher.

The real relay/model answered **“Two plus two is 4.”** The test also checked the
named ZIP held the old editor settings before mutation, all effective adapted
settings, unchanged permissions and owned-process shutdown. This is one short
real model request; it does not establish an autonomous coding benchmark.

### settings.json — lines 1–23

![settings.json — lines 1–23](assets/localrelayinference/adapted-settings-01.png)

### relay-and-model-configuration.json — lines 1–53

![relay-and-model-configuration.json — lines 1–53](assets/localrelayinference/relay-and-model-01.png)

### relay-and-model-configuration.json — lines 49–93

![relay-and-model-configuration.json — lines 49–93](assets/localrelayinference/relay-and-model-02.png)

### all-effective-rabbithole-parameters.json — lines 1–53

![all-effective-rabbithole-parameters.json — lines 1–53](assets/localrelayinference/all-editor-parameters-01.png)

### all-effective-rabbithole-parameters.json — lines 49–98

![all-effective-rabbithole-parameters.json — lines 49–98](assets/localrelayinference/all-editor-parameters-02.png)

### Actual Model Hosting view — model ready

![Actual Model Hosting view — model ready](assets/localrelayinference/model-hosting-ready.png)

The two effective-parameter captures cover all **50 registered RabbitHole settings**,
including unchanged permission, workflow, research and RAG settings. Long workflow
prompt strings extend horizontally; their parameter/value source remains in the
[extension manifest](../codingagentlib/vscode/package.json). API key fields are redacted
when populated. [Machine-readable capture evidence](assets/localrelayinference/evidence.json)
lists all names and visible line ranges. The relay/model captures cover the model
repository/revision, token/timeout limits, routes, owned command and every launcher
argument. The ready view shows the actual running native host.

The launcher verifies a real `/api/chat` response before adapting RabbitHole.
A failed chat preflight restores previous routes and leaves editor settings untouched.
`--once` requires `--no-vscode`: it stops the service, so its endpoint cannot
be saved as a running editor service. Keep the normal launcher terminal open.

RabbitHole sends repository guidance, tool schemas and session context even for a
short greeting. The CPU preset allows only 192 input tokens, so a full editor
envelope will often be rejected. Previously, even an 8192-token host rejected an
observed initial editor request of about 51000 characters. No automatic trimming
is performed; choose a larger explicit context and timeout for that workload. A successful
short startup probe alone does not establish that a full editor turn fits. Raising
the input limit requires restarting the launcher/model and can increase memory
use and CPU prompt-processing time.

The pinned model config advertises `max_position_embeddings: 262144`. Lighter
checks prompt tokens plus requested output against that shared capacity. The
launcher computes input allowance as the chosen total context minus `--max-tokens`
(192 input tokens with the default 256 total / 64 output preset). To opt into full
capacity, pass `--context-tokens 262144` and allow a longer request timeout. Explicit input/output bounds exceeding
the total capacity are rejected. Large windows are capacity settings, not a RAM
or latency guarantee; the full window has not been exercised on this CPU host.
