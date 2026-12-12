# RabbitHole for VS Code: get started

## 1. Install and open

1. Install the RabbitHole `.vsix` for your extension host's OS and architecture: **Extensions → … → Install from VSIX**.
2. Run **Developer: Reload Window** after updating.
3. Open a project folder, trust it, and save your open files.
4. Press **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS), then run **RabbitHole: Open Chat**.

Use desktop VS Code with a filesystem workspace. Browser-only VS Code and virtual workspaces are unsupported. SSH/container workspaces need the package for the remote extension host. The installed extension includes its native worker; Python and Rust are not required to run it.

Building your own VSIX? See [Build and install](../codingagentlib/vscode/README.md#build-and-install).

## 2. Choose how to connect to a model

Open the command palette and run **RabbitHole: Configure Model Provider → Primary (Build / Coding)**.

| Connection | Choose it when… | Required configuration |
| --- | --- | --- |
| **Existing suite relay · default** | You run the local suite server or a compatible suite relay. | Relay `/api/chat` URL; configure its active model at `/relay`. |
| **Web providers · select multiple** | You want to use a provider website without an API key. | Check one or more providers. Prompts submit and replies return automatically in a browser. |
| **OpenAI-compatible provider** | You want automatic model requests. | Full chat-completions endpoint, model ID and usually an API key. |

### Web providers: enable several, use one per run

Available: **ChatGPT, Gemini, Claude, Microsoft Copilot, Grok, Meta AI, Mistral Le Chat, DeepSeek, Kimi and Qwen**.

Use the setup command's checkboxes, or open **Settings** with **Ctrl+,** and search exactly:

```text
codingagent.webProvider
```

Under **Codingagent: Web Provider**, add the providers you want. Keep the **User** tab selected; do not type “user” into the search box.

The equivalent **User Settings (JSON)** entry is:

```json
{
  "codingagent.webProvider": ["gemini", "claude", "chatgpt"]
}
```

- **Several entries:** RabbitHole automatically chooses one provider at random at each run or resume and keeps it for that run. Requests are not broadcast to the list.
- **One entry:** RabbitHole uses it without asking.
- **Empty list `[]`:** use the separate Transport, Endpoint and Model settings.

The selected web provider supplies its URL, model ID and text-input configuration. No separate URL/model edits or API key are needed. Sign-in, free limits and available website models depend on the provider and your account.

**Model turns execute in a visible browser:**

1. Start the run. RabbitHole opens the selected provider, fills its input and submits the prompt.
2. Sign in or handle site challenges in that window if prompted.
3. RabbitHole reads the reply and continues the agent loop automatically.

Install Chrome/Edge on the extension host, or run `npx playwright install chromium` from the RabbitHole extension directory. A graphical desktop is required there. Login state lasts until the extension closes. Site layout changes can interrupt automation; live provider compatibility has not been verified.
Upload original attachments on the provider website when needed. Saving provider settings never starts a run.

### Direct API: automatic requests

Use **Configure Model Provider → Primary → OpenAI-compatible provider**. Enter the full endpoint, such as `https://api.openai.com/v1/chat/completions`, the provider's model ID, and its API key.

The wizard stores the key in **VS Code SecretStorage**. Leave `codingagent.apiKey` empty in Settings; that field stores keys as plaintext. A blank wizard key preserves an existing stored key. **RabbitHole: Remove Stored Provider Key** removes a stored key.

Use HTTPS for remote endpoints; loopback HTTP is supported for local services. Clear the enabled web-provider list when switching manually to API or relay settings; the setup wizard does this automatically.

When the endpoint sits behind an API gateway that needs its own credentials, add them with `codingagent.headers`, a map of header names to string values. A Cloudflare Access service token looks like this:

```json
"codingagent.headers": {
  "CF-Access-Client-Id": "<client id>",
  "CF-Access-Client-Secret": "<client secret>",
  "User-Agent": "TLAL-OS-extension/1.0"
}
```

`User-Agent` replaces the HTTP client's default. Some gateways and bot-protection rules reject a default agent such as `Python-urllib/...` with a 403 HTML page even when the service token is valid, so set a plain agent string when an endpoint is only reachable that way.

They are sent on every direct and relay request, applied after `Authorization` so a gateway scheme can replace it. `Content-Type`, `Host`, `Cookie`, `Content-Length` and hop-by-hop headers belong to the transport and are rejected. Per-role overrides (`codingagent.purposeModels`, `handoffContinuation`, `handoffDetector`, `decisionModel`, `reviewerModel`) accept the same `headers` map and otherwise inherit the primary one. Unlike the API key, these values have no SecretStorage path yet and are stored in Settings as plaintext.

### Local models or the suite relay

For the repository's local LFM3 setup, run `./localrelayinference.sh` from the checkout and follow [the launcher guide](LOCALRELAYINFERENCE.md). It starts/configures the local services and adapts RabbitHole's editor settings.

The default relay endpoint is `http://127.0.0.1:8000/api/chat`; the server must be running. Manage server models through its `/relay/` page. To use another relay, choose **Existing suite relay** and supply its full endpoint. The former VS Code Model Hosting panel has been removed.

## 3. Allow the work you want

Start with **Plan** to inspect and propose work, or **Build** to implement it. Describe the goal and choose **Start new run**. Review the confirmation before approving.

| Setting | What to choose |
| --- | --- |
| `codingagent.executionMode` | `plan` for inspection; `build` for implementation. Default: `build`. |
| `codingagent.allowEdits` | Allow file edits in new Build runs. Default: `false`; enable it for a run when needed and review the run confirmation. |
| `codingagent.allowCommands` | Allow command execution in new Build runs. Default: `false`; enable it when needed, configure exact executable names, and review the run confirmation. |
| `codingagent.allowedCommands` | Trusted executable names or absolute paths. Default: `node`, `npm`, `bash`, `sh`, `python`, `python3`. Add other tools such as `git` or `cargo` only as needed. |
| `codingagent.commandReview` | `run` for run-level approval; `per-action` for additional command/script review. |
| `codingagent.verificationCommands` | Optional exact project checks required before successful completion. Configure these for your project; they still need command permission. |

The run dialog shows the actual permissions and executable list. Programs run with your extension host account's OS permissions; the allowlist is not an OS sandbox. Use Git or backups for recovery.

## 4. Adjust limits only when needed

Search these names in **Settings**, or run **RabbitHole: Open Settings**.

| Setting | Default | Purpose |
| --- | --- | --- |
| `codingagent.maxSteps` | `500` | Pause after this many planning steps; range 1–500. |
| `codingagent.maxRunSeconds` | `0` | Run/resume time limit; `0` disables it. |
| `codingagent.requestTimeoutSeconds` | `180` | Model-turn timeout, including retries. Allow enough time for browser sign-in and generation. |
| `codingagent.maxModelRetries` | `2` | Additional temporary-failure model attempts; does not retry tool actions. |
| `codingagent.compactHistory` | `true` | Send a bounded history view while retaining the full local audit. |
| `codingagent.historyBudgetCharacters` | `80000` | Soft history size in characters, not the model's token/context limit. |
| `codingagent.includeDiagnostics` | `true` | Include workspace diagnostics in approved requests. |
| `codingagent.diagnosticsLimit` | `80` | Maximum diagnostics per turn. |
| `codingagent.inputModalities` | `["text"]` | Declare actual API-model input support; declaring a capability does not add it to a model. |

## 5. Optional advanced configuration

These are not required for your first run.

| Feature | Configuration |
| --- | --- |
| Different models for planning, review or other roles | **Configure Model Provider** → choose the role. `codingagent.purposeModels` holds purpose overrides. Explicit role overrides remain independent of the enabled primary web-provider list. |
| Reviewer | `codingagent.parallelReviewer`: `auto`, `manual` or `off`; optional `reviewerModel`. |
| Decision model / completion judge | `decisionMode` / `decisionModel` and `judgeMode` / `judgeModel`, under `codingagent`. Extra model calls can add cost or browser requests. |
| Model handoff | `codingagent.handoffMode`, `handoffContinuation`, `handoffDetector`. Default `shadow`; inactive without a continuation role. |
| Research and RAG | `codingagent.research.*`; RAG requires its own configured database and, where needed, embedding service. |
| Reusable task prompts | `codingagent.promptWorkflows`; selecting a template prepares an unsent draft. |

For detailed formats and examples, see the [extension guide](../codingagentlib/vscode/README.md) and [SDK HOWTO](../codingagentlib/README.md#howto-choose-files-and-integrate-codingagentlib).

## Daily use and quick fixes

- **Pause / resume:** answer questions or add instructions with **Resume / send follow-up**. Resume requires approval again.
- **Stop:** aborts requests and interrupts active commands. Closing the chat panel alone does not stop work.
- **Review and export:** inspect changes with VS Code/Git; **Export result ZIP** includes results and observed evidence. **Saved sessions** restores local runs.
- **Missing command or setting:** check that RabbitHole is enabled in the current extension host, install the latest matching VSIX, then reload the window.
- **Wrong provider:** check `codingagent.webProvider` and any explicit model-role overrides. Use `[]` for API/relay mode.
- **Connection refused / fetch failed:** check the configured endpoint and that the local service is running. Web mode needs no suite relay.
- **Unsaved-file warning:** save project files before starting or resuming.

Sessions and recovery data are stored under the project's `.codingagentlib-rust/` directory. For portable configuration/key backups, see [Configuration manager](CONFIGMANAGER.md); archives contain plaintext credentials.
