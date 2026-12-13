# Local server and relay

The Python server provides a local model relay and optional APIs for agent
runtimes, resources, storage and integrations. It binds to `127.0.0.1` by
default. The VS Code extension and CLI do not require it; start it when a client
needs the local relay or one of its services.

## Start

From the repository root:

```sh
python3 server/server.py
```

Open `http://127.0.0.1:8000/relay` to configure a model provider. Clients use
`http://127.0.0.1:8000/api/chat` for the relay. Provider credentials and other
private service data are stored outside the served source tree. Use `--config`
to choose a private provider configuration file and `--port` to choose another
local port.

The server can also host an agent runtime for browser clients. Set
`--agent-workspace` to the project directory and use `--agent-allow-command`
to choose executable names the agent may request. Commands still require the
client's configured permission and approval. The host process has ordinary OS
permissions; use the documented Docker isolation options when command isolation
is required. Run `python3 server/server.py --help` for all options.

## SuiteDB document/vector/graph service

Back up suite configuration and API keys with the repository's
[`configmanager.sh` guide](../docs/CONFIGMANAGER.md). It follows default/custom
provider paths and uses SQLite backup for configuration libraries. Browser and
RabbitHole SecretStorage settings use explicit local exchanges; archives remain
outside served workspaces and are not encrypted.

The normal server starts SuiteDB at `database/suite.sqlite3` beside `--config`.
For local desktop/server deployments, keep `--config` in a private user data
directory and bind to `127.0.0.1`. Existing database schema is validated before
startup can initialize or alter it; unrelated SQLite files are rejected.
`POST /api/database` accepts version-1 JSON document/vector/graph commands;
`POST /api/database/mcp` exposes read-only stateless MCP 2026-07-28 discovery and
query tools. Both require a loopback peer, the same localhost origin and
`X-Architex-Request: 1`. Database directories and journal files are private.
See the [SuiteDB guide](../codingagentlib/DATABASE.md) for command schemas,
SDKs, backups, limits and qualification. The service targets the trusted local
suite; it does not provide remote tenant authentication or distributed storage.

## Task tracker MCP bridge

`POST /api/trackers` connects the VS Code Agent Multiplexer to the Rust stdio
MCP server in [`mcp-server`](../mcp-server/README.md), replacing the previous
Python tracker adapters. The server carries forward Jira, GitHub Issues,
GitLab, Linear, YouTrack, Plane, OpenProject, Redmine, and Taiga support, and
adds Shortcut, Azure DevOps, and GitHub Projects. Build it with
`cargo build --release --locked --manifest-path mcp-server/tracker/Cargo.toml`.
The tools support Jira, Linear, Shortcut, Azure DevOps, GitHub Issues, GitHub
Projects, GitLab, YouTrack, Plane, OpenProject, Redmine, and Taiga. The HTTP
adapter requires a loopback peer, same-origin request, and
`X-Architex-Request: 1`. Provider tokens are request-scoped and are not saved;
redirects are rejected, responses are bounded, and writes are never retried.
The Multiplexer offers explicit create/update and additive task import actions.
Provider behavior has not been live-qualified against user instances.
Issue listing returns pages of at most 100 records and an opaque next cursor;
the extension and headless CLI follow at most 10 pages per sync, with bounded
splitting for APIs that return a single list. The local task board remains
limited to 100 tasks.

### Local model management

Open `http://127.0.0.1:8000/relay` and scroll to **Local model hosting**.
Add a Hugging Face `owner/model` entry pinned to its full 40-character commit SHA,
choose an explicit chat template and token limits, and save the catalogue and
routes. Select a default local/remote model and optional input overrides there.
Local hosting currently supports text only.

Launch the server with `--lighter-executable /absolute/path/to/lighter-serve` to
enable **Start**. Starting is explicit and may download weights; saving does not
launch inference. Use **Refresh status** to inspect readiness/errors and process
logs, and **Stop** before changing a running catalogue. Restarting the suite server
does not automatically start models. A compatible Lighter executable and sufficient
memory/cache space are required; the management UI does not install Lighter.

## Optional Lighter hosting and input model selection

The suite exposes same-localhost administration at `/api/model-hosting`
(`X-Architex-Admin: 1`). Local launch is disabled unless the server is started with
`--lighter-executable /absolute/path/to/lighter-serve`. The private catalogue and
input routes live beside provider settings in `model-hosting.json`; override that
location with `--model-hosting-config`. Saving never starts or downloads a model.

The RabbitHole **Model Hosting** sidebar connects to the suite server, inspects a
Hugging Face repository to pin its commit, saves local models, and explicitly
starts/stops them. Default and text/image/audio/video/file overrides select local
models or saved provider profiles. Profiles can point to remote APIs or locally
running compatible services; selectors label loopback endpoints separately.
Empty overrides inherit Default. Mixed
inputs must fit one selected model; conflicting overrides fail. Explicit provider
requests retain precedence. Chat requests use the currently saved routes, so route
changes apply to subsequent requests without an editor refresh step.
Remote provider credentials remain in the existing relay settings, accessible at
`/relay/`; the sidebar does not receive keys.

The `/relay/` provider editor accepts extra request headers, one `Name: value` per line, and an extra JSON object merged into provider calls. Header values stay in the relay provider file, are not returned to the browser editor, and are redacted in opt-in provider traces. Header edits add or replace named values while preserving other saved headers; a separate control clears all headers. Transport-owned and hop-by-hop headers, invalid JSON, and JSON keys that would override relay-managed fields are rejected.

## Hosted inference providers

The relay includes native profiles for [Anthropic Messages](https://docs.anthropic.com/en/api/messages), [Cohere Chat v2](https://docs.cohere.com/v2/reference/chat), and [Google Vertex AI Gemini](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/reference/rest/v1/projects.locations.publishers.models/generateContent). Anthropic accepts text, inline images and PDF input; Cohere accepts text and inline images; Vertex Gemini accepts text, images and PDFs and uses Gemini response-modality handling. Select a model that supports the declared inputs.

For Vertex AI, enter the Google Cloud project ID and location, then paste a Google OAuth access token into the credential field. The token is stored as a relay secret but expires; refresh it manually with `gcloud auth print-access-token`. The caller needs permission to invoke Vertex AI models. A quota project can be supplied as an extra `X-Goog-User-Project` request header when required.

OpenAI-compatible templates are available for [Azure OpenAI](https://learn.microsoft.com/en-us/rest/api/aifoundry/azureopenai/chat), [Mistral](https://docs.mistral.ai/api/endpoint/chat), [DeepSeek](https://api-docs.deepseek.com/api/create-chat-completion/), [xAI](https://api.x.ai/docs/), [Hugging Face Inference Providers](https://huggingface.co/docs/inference-providers/en/tasks/chat-completion), Baseten, Anyscale private deployments, Together AI, Fireworks AI, Groq, OpenRouter, Eden AI, LiteLLM, vLLM, llama.cpp, Ollama, and OpenLLM. These use non-streaming Chat Completions. Azure OpenAI uses the v1 chat endpoint, its deployment name in the model field, and the `api-key` header. Hugging Face accepts a Hub model ID and optional routing suffix, such as `:fastest`. For each provider, enter a credential and model available to your account; adjust the endpoint for custom deployments. Anyscale’s former shared Endpoints URL is no longer a usable default; configure the URL of your own Anyscale endpoint. Account model access, rate limits, and endpoint availability are controlled by each provider.

AWS Bedrock uses the Converse API with AWS Signature Version 4. Set the model ID and region, then provide an access key ID and secret access key in the relay profile, optionally with a session token. The relay also reads `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` from its environment when profile keys are empty. These credentials stay in relay configuration and are excluded from ordinary browser reads; explicit secret-bearing exports include them. The relay signs the exact request body and supports text conversations. Configure IAM permissions for `bedrock:InvokeModel` on the selected model.

## OpenAI-compatible inference servers

The relay can connect to vLLM, llama.cpp, Ollama, and OpenLLM through their
OpenAI-compatible Chat Completions APIs. Add the provider from `/relay`, select
the served model name, and adjust the endpoint if the server uses another host
or port. Defaults use loopback HTTP: vLLM `127.0.0.1:8000`, llama.cpp
`127.0.0.1:8080`, and Ollama `127.0.0.1:11434`. OpenLLM defaults to its hosted
`www.openllm.sh` gateway; use an account API key there, or change the endpoint
to the local daemon at `127.0.0.1:8787/v1/chat/completions` using the
OpenLLM local daemon profile. API keys are
optional for local server profiles. Only declare input modalities the selected
model/server supports.
The relay sends non-streaming chat requests. See the upstream docs for
[vLLM](https://docs.vllm.ai/en/stable/serving/openai_compatible_server/),
[llama.cpp](https://github.com/ggml-org/llama.cpp/tree/master/tools/server),
[Ollama](https://docs.ollama.com/openai), and
[OpenLLM](https://docs.openllm.sh/).

The managed Lighter path accepts text only. Other local input architectures can
use a separately running compatible service saved as a provider profile, with
its supported input capabilities. Video input is inline MP4/WebM (Gemini uses
inlineData); no media is silently converted to text.

LFM3 architecture support and pinned Hub downloads are proposed in
[Lighter PR #16](https://github.com/BDUG/Lighter/pull/16), merged upstream. Build
the reviewed commit explicitly for a reproducible setup:

```sh
git clone --no-checkout https://github.com/BDUG/Lighter.git /tmp/lighter-lfm3-host
git -C /tmp/lighter-lfm3-host checkout 713be12816b52ee65d399148151d6a7d8ede8d94
cargo build --locked --release --no-default-features --features server \
  --manifest-path /tmp/lighter-lfm3-host/Cargo.toml --bin lighter-serve
RAYON_NUM_THREADS=4 python3 -m server --bind 127.0.0.1 --port 8000 \
  --lighter-executable /tmp/lighter-lfm3-host/target/release/lighter-serve
```

Open `/relay` or the editor Model Hosting view. Inspect `LiquidAI/LFM3-1.7B`, add
the pinned catalogue entry, save a local Default, then explicitly start it. Tested
model revision: `1da06bec6a819da10b54c67e5c90972b46d81871`; use template `lfm3`.
The initial start downloads about 3.4 GB of weights and needs additional memory.
No Hub Python or Jinja code is executed. This is CPU text inference without LFM3
quantization, tool-call formatting, GPU or distributed serving. Model quality and
throughput are separate from the observed inference smoke checks.

Reproduce the real protected management/default-route/chat/stop check with:

```sh
python3 scripts/verify-lighter-hosting.py \
  --lighter-executable /tmp/lighter-lfm3-host/target/release/lighter-serve \
  --report /tmp/model-hosting-real.json
```

This opt-in check starts a disposable suite server and actual native inference;
it may download model weights. Ordinary suite tests use labelled fixtures.

Management actions are POST objects: `inspect` with `repository`, `save` with
`config`, and `start`/`stop` with a saved `id`. GET returns catalogue/routes/status.
Configuration format is `suite-model-hosting`, version 1, with `models` and
`routes:{default:{kind:"local"|"remote",id},inputs:{text:...,image:...}}`.
Models pin repository/revision, an explicit chat template and bounded token limits.
In the persisted format, `kind:"remote"` selects a saved provider profile,
including loopback services; `kind:"local"` selects a managed Lighter entry.
Executables/launch flags cannot be supplied through these actions. Server shutdown
stops owned hosts. Bounded host logs redact service and Hugging Face tokens.

## One-command local LFM3

[`localrelayinference.sh`](../docs/LOCALRELAYINFERENCE.md) offers a named configuration ZIP,
builds/reuses the trusted CPU host, starts an owned loopback relay/model and adapts
RabbitHole. The managed model catalogue accepts `requestTimeoutSeconds` (1–1800,
default 300); the launcher selects 120 for a small CPU preset (256 total context,
64 output tokens, 4 threads). Explicit larger contexts/timeouts remain available.
`--model-hosting-ready-timeout` controls
server-owned download/load readiness (default 300); the launcher selects 1800.
The Model Hosting UI exposes the model request timeout.

For interactive provider and VS Code RabbitHole setup, run
`../configrabbithole.sh` from this directory (or `./configrabbithole.sh` from the
repository root). See [configuration guide](../docs/CONFIGRABBITHOLE.md).

### Automatic web chat providers

Suite coding tabs call `POST /api/web-model` on their same localhost server
(`X-Architex-Request: 1`). The server lazily starts the fixed Node JSON-lines
bridge, which reuses the editor browser transport for all ten predefined providers.
Install Node.js and `npm ci --prefix codingagentlib/vscode`; install Chrome/Edge
or run `npx --prefix codingagentlib/vscode playwright install chromium`. The host
needs a graphical desktop. Cookies remain in temporary per-chat/provider contexts,
never in server settings or configuration archives. Stop sends cancellation by
request ID. Server shutdown closes the bridge/browser. Missing dependencies fail
with an error; no manual copy/paste fallback is used. Sign-in/MFA/CAPTCHA require
the user, and provider availability is separate from local fixture qualification.

### Agent command isolation

Agent command tools use relay host permissions by default. To run one-shot
commands and managed scripts in the locally installed digest-pinned Docker
image, configure both startup options:

```sh
python3 server/server.py \
  --agent-docker-image registry.example/build@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  --agent-command-isolation docker
```

The host verifies that the image is present and never pulls it. Container
networking is disabled and the configured workspace is mounted. Interactive
process tools and host Python environments are not available in Docker command
isolation. The image must provide `python3`, which startup probes for the
in-container watchdog that stops a task if the relay/client process is lost.
Host mode remains the default.

## Default agentic resource catalog

The relay reads its default provider directory from
[`agentic_resource_sources.md`](agentic_resource_sources.md), transcribed from
the supplied 100-source CSV. The existing `/api/skills` catalog indexes
matching `SKILL.md` files from the skill sources. `POST /api/agentic-resources`
lists and indexes matching persona and workflow files. `list`, `search`, `read`,
`context`, `status`, and `refresh` are available on that endpoint. Framework and
reference entries are listed as metadata only.

Online startup and daily refresh index bounded HTTPS GitHub archives; the
catalog stores selected Markdown/text and inert JSON/YAML workflow definitions
in the private skill SQLite database. It does not execute imported content,
activate a persona/workflow, enable skills in app profiles, install source code,
or change agent permissions. `--skills-offline` prevents refresh and uses the
local cached catalogs.

## Always-on Remote Agent Control

The separate [`remote_control`](remote_control/README.md) service runs approved
Coding Agent tasks on a self-hosted Linux host after the browser or laptop
disconnects. It provides a responsive PWA for task status, human follow-up,
stop, and diff review. It uses a clean per-task Git clone and a rootless,
network-disabled Docker container. The service binds to loopback and expects a
trusted HTTPS reverse proxy; it does not extend the local suite relay's API or
share its task queue. The detailed guide covers configuration, image building,
pairing, restart behavior, and the current qualification boundary. Start it
with `python3 server/remote_control_server.py --config /etc/tlal-remote-control.json`.
