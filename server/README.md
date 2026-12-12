# presentiX

A local-first, PPTx-style presentation studio in the agentic desktop suite. Create editable slide decks, rehearse in presentation mode, exchange PPTX files, and collaborate with a slide-aware AI assistant. No build or account is needed for the editor and editable PPTX interchange. Preserve appearance import additionally uses the local Python server, LibreOffice Impress and PyMuPDF.

## Start

From the repository root:

```sh
python3 server/server.py
```

Open the `/webapps/presentiX/` path on that server (default port 8000). Keep the repository folders together: the tool reuses the vendored JSZip library and shared AI chat. Opening `webapps/presentiX/index.html` directly also supports local editing and PPTX import/export; same-origin HTTP hosting is recommended for AI chat.

## Build and edit a deck

- Use the slide thumbnails to switch slides. **＋** adds a slide; **Duplicate**, **Delete**, **↑** and **↓** manage slide order. Delete and New deck ask for confirmation.
- Add **Text**, **Rectangle**, **Ellipse** or a raster **Image**. Click an object to select it, drag to move it, and drag its corner handle to resize. Arrow keys nudge a selected object; hold Shift for 10-pixel steps.
- The right panel edits text, position, size, rotation, font size, bold, text color, fill and alignment. Objects can be duplicated, deleted or moved forward/back. Fine-grained properties require a wider window; the panel is hidden on narrow screens.
- Set each slide's title, background and speaker notes. Select 16:9 or 4:3 format; this changes the canvas height and preserves object coordinates, so review placements after switching format.
- Fit zoom follows the available canvas size. Fixed zoom levels allow closer editing with canvas scrolling.
- **Undo / Redo** or Ctrl/Command Z / Shift Z restore document edits, slide operations and applied AI proposals. History lasts for the page session.

Changes autosave to this browser's storage. Storage has a size limit, especially for image-heavy decks. Export important work; clearing browser data removes the saved deck. JSON backups preserve the full editable presentiX model. No files are written automatically to your disk.

## Animate objects and slides

Open **Animations & transitions** in the right panel. Select an object and choose Fade, Fly from left/right/top/bottom, Zoom in, or Spin in. Set its duration (0.1–10 seconds), delay (0–30 seconds), and sequence order (0–10000). Equal order values retain canvas order; animation order does not change layer stacking or object geometry.

**On click / Next** starts a new group. **With previous** starts relative to the previous object's start; **After previous** starts after its duration. Each object's delay is added to that start. A sequence that begins with With/After previous runs automatically on entering the slide. Use **Apply entrance to all objects** to copy the selected settings in canvas order, or **Clear slide entrances** to remove object effects. These edits support Undo/Redo and autosave.

Choose a slide transition (Fade, Push left/right, Zoom) and its duration separately. **Preview animations** rehearses the current slide without changing the deck. In slideshow mode, Next/Space/slide clicks reveal the next click group before advancing to the next slide. Previous steps backward through groups, then returns to the fully revealed previous slide. **Replay slide** restarts its choreography. Resizing retains the current reveal step. Reduced-motion preferences remove animated movement and delays while keeping click sequencing.

JSON and Project ZIP preserve all animation settings. PPTX supports native slide transitions and retains object entrance metadata for presentiX round trips; native PPTx object-animation export is not supported. The same optional `element.animation` and `slide.transition` fields are available to AI chat and the coding agent through the deck schema. Only the documented effect names are accepted—no scripts or custom CSS.

## Present

**▶ Present** opens the active slide in a window-filling presentation view. Previous/Next, arrow keys, Page Up/Down and Space navigate; Escape exits. Speaker notes remain private to the editor and are not shown on the presentation canvas. The viewer plays declarative entrance effects and slide transitions. It does not execute slide scripts or external content.

## PPTX import and export

**Open PPTX / JSON** opens a `.pptx` presentation or a presentiX JSON backup. Successful imports replace the deck as one undoable operation; invalid imports leave the current deck intact. **Export PPTX** downloads a standard OOXML presentation with slide order, editable text boxes, basic shapes, embedded raster images, backgrounds and speaker notes. Export runs locally in the browser and includes the required package relationships, master, blank layout and theme.

Import follows the presentation's slide relationships and ordering. It reads text and paragraph breaks, basic rectangle/ellipse geometry, positions, sizes, rotation, solid RGB/theme colors, basic font properties, embedded PNG/JPEG/GIF/WebP images and notes. Simple groups are flattened into editable objects. Standard slide dimensions are normalized to a 960-pixel-wide canvas. No external images or linked content are fetched.

PPTX interchange is **not lossless** for arbitrary PPTx decks. The import report lists simplifications. Mixed run formatting, fonts, bullets, borders, crop settings, master/layout artwork, effects and rotated groups can change; complex shapes become rectangles. Charts, tables, connectors, audio/video, embedded objects, vector images, external object-animation timelines and unsupported slide transitions are skipped. Fade, left/right push and inward zoom slide transitions are imported and exported; PPTX transition durations map to fast/medium/slow speeds. Object entrance settings from presentiX exports are retained in a validated XML extension for re-import, but PPTx shows the objects statically. External editors may strip this extension. Unsupported content is not retained in the exported deck. Use a copy of the original PPTX and review imported slides before presenting. Fonts are not embedded; image/format support also varies between PPTx versions.

The editor does not impose content byte, text-length, slide-count, object-count or archive-expansion limits. File structure, supported element types, embedded image formats and unique IDs are still validated. Macros and external resources are never executed.

## AI chat

Click **AI chat** or **Create with AI**. Ask for a new deck, a pitch outline turned into slides, concise wording, better hierarchy, a coherent palette, or speaker notes. Questions can be answered without edits. Creating/editing a deck returns a complete proposed presentation for review.

The assistant receives the complete deck, element coordinates and styles, speaker notes, active slide and selected object, document schema, response schema and any attached reference text files. Embedded images are included in the JSON as data URLs, not as a provider-specific vision input. Review what you share. The shared 600,000-character request limit can exclude image-heavy decks; use a smaller deck or turn off document context for general questions.

Configure only the relay URL in this editor's **Relay** settings. Configure providers and API keys on the relay's `/relay` page. Read [shared AI chat](../shared-ai/README.md) for provider setup, attachments, request/schema downloads, errors and cancellation. A live provider requires working credentials and network access.

Read the response and click **Review proposed edit → Apply reviewed edit**. Responses must match the request and unchanged deck snapshot and pass document validation. Nothing applies automatically. Both the native Undo and **Undo AI edit** can restore an applied proposal; the latter refuses to overwrite subsequent edits. AI changes are blocked while importing, exporting or dragging an object. AI replies do not execute commands or independently verify factual claims.

## Verification

```sh
node webapps/presentiX/project-test.cjs
node webapps/presentiX/animation-test.cjs
node webapps/presentiX/animation-browser-test.cjs
python3 webapps/presentiX/pptx-fixture.py create /tmp/presentix-fixture.pptx
node webapps/presentiX/browser-test.cjs
```

The browser test needs the suite server on port 8000, Playwright, `/usr/bin/chromium` and Python's `python-pptx` package (development verification only). It covers editing/dragging, history, images, ordering, presentation navigation, persistence, real PPTX round trips, notes, independent import fixtures, independent reading of exports, atomic invalid import rejection, and mocked AI review/apply/Undo. It does not establish pixel-perfect PPTx rendering or live provider availability.

SVG images from graphiX or other editors can be inserted from local disk or the shared virtual disk. They are converted to embedded PNG images (up to 2048 pixels per side) to preserve their appearance in JSON backups and PPTx exports. SVG scripts and external resources are disabled during conversion.

## Workspace extensions

Open **Workspace** beside the virtual disk controls, or press **Ctrl+K / Cmd+K**, for searchable commands, content search and reviewed bulk replacement, named recovery points, portable workspace backups, three tool-specific AI workflow drafts, document validation/insights, and coding-agent handoff ZIPs. Restores preserve a recovery point first and reject stale or invalid changes. Files can move through either local or virtual disk.

See the [workspace tools guide](../shared-suite/WORKSPACE.md) for this app’s native backup behavior, raw source/formula search, inspection measurements and interoperability limits. Workflow drafts never send an AI request automatically.

## Tool-specific productivity actions

Open **Workspace → Tool actions** for reviewed editing helpers, JSON/Markdown/CSV inventories and a tool-specific AI review draft. Changes use native validation and save recovery before application. See the [action catalog and interchange guide](../shared-suite/WORKSPACE.md#tool-actions-and-portable-inventories) for this app’s operations and limits.

Additional **Workspace → Tool actions** capability: Scale text across slides while preserving object geometry and speaker notes. Review the native change preview before applying; a recovery point is saved automatically.

**Productivity extension:** Fit a complete slide composition inside margins with uniform scaling and preserved image proportions. Use **Workspace → Tool actions** to review and apply native changes.

**Reusable variants:** Duplicate an editable slide with new slide/object IDs, including images and notes. Available through **Workspace → Tool actions**, with native validation, preview and recovery.

## Import with the source appearance

**PPTX import → Preserve appearance · server** is the default. The Python server
uses LibreOffice to render the entire slide composition, then imports 1920-pixel-wide
slide images. Masters, gradients, layered artwork, connectors, image cropping and
mixed text formatting remain visible together. Speaker notes are retained; visible
slide text is also retained as reference text. You can add editable objects on top,
reorder/duplicate slides, present the deck, and export the visible result to PPTX/JSON.
Rendered source objects are a single static image per slide, rather than individually
editable shapes. Fonts/layout may differ from Microsoft PowerPoint; video, interactive
links and object animations are not reproduced. This is not full PowerPoint parity.

The attached regression deck `TEST PPT.pptx` (13 slides, including a 5.9 MB source
image) was verified with this mode. **Original PPTX** downloads the unchanged upload
during the current page session. This button is not a download of edited contents;
use **Export PPTX** for those. The original file is not embedded in native JSON backups.

Server setup (Debian/Ubuntu example):

```sh
sudo apt-get install libreoffice-impress
python3 -m pip install -r server/requirements-presentix.txt
python3 server/server.py --skills-offline
```

Open presentiX from that server origin, choose the mode and open your PPTX. Rendering
runs locally without an AI call and uses an isolated temporary Office profile. If
LibreOffice/PyMuPDF is unavailable, the import reports the dependency and leaves the
current deck intact. Choose **Editable objects · simplified** for browser-only import
or to edit individual supported source objects with the existing fidelity warnings.

Rendering runs one conversion at a time with a 90-second execution timeout. Uploads,
expanded package contents, slide counts and rendered image sizes have no app-imposed cap.
Linked external media/documents are refused; embed them in the source deck first.
Large rendered decks can exceed browser localStorage capacity: the header explicitly
reports **Not saved locally**. Download PPTX or JSON before closing; imported contents
remain available in memory. Keep the original PPTX for full source-object editing and
PowerPoint playback. Rendering temporary files are removed after conversion.

Run `node webapps/presentiX/appearance-browser-test.cjs` when Office/PyMuPDF are installed.
Set `PPTX_FIXTURE_PATH`, `PPTX_EXPECTED_SLIDES` and optionally `PPTX_SCREENSHOT_PATH`
to test a local deck. Uploaded user files are not added to the repository.

## PPTX appearance rendering

`POST /api/presentix/render` accepts raw PPTX bytes with content type
`application/vnd.openxmlformats-officedocument.presentationml.presentation` and
`X-Architex-Request: 1` from the same local suite origin. Install LibreOffice Impress
and `server/requirements-presentix.txt` to enable it. The route returns full-slide
images, extracted text, speaker notes and fidelity warnings. It does not use an LLM
or execute uploaded scripts/macros. External linked media/documents are rejected.
Limits and editing/export semantics are described in the
[presentiX guide](../webapps/presentiX/README.md#import-with-the-source-appearance).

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
