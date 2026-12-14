# RabbitHole playbook

This guide walks through the main RabbitHole VS Code and CLI features from
installation to review. Each workflow is written as actions you can follow in
order. Screenshots are captured from an installed Linux x64 VSIX using an
isolated VS Code profile; empty views show the first-run state.

## Pick a workflow

| Goal | Start here | Screenshot |
| --- | --- | --- |
| Connect a model and inspect a project | [Install and first run](#1-install-and-first-run) | [Chat](media/playbook/chat.png) |
| Plan safely, then make a change | [Plan, build and review](#2-plan-build-and-review) | [Chat](media/playbook/chat.png) |
| Reopen or hand off work | [Sessions, branches and exports](#3-sessions-branches-and-exports) | [Chat](media/playbook/chat.png) |
| Add skills, personas or workflows | [Agent Resources](#4-agent-resources) | [Resources](media/playbook/agent-resources.png) |
| Save reusable run guidance | [Agent Profiles](#5-agent-profiles) | [Profile editor](media/playbook/agent-profile.png) |
| Create native or n8n workflows | [Workflow Designer](#6-workflow-designer) | [Designer](media/playbook/workflow-designer.png) |
| Connect a vector database | [RAG Integrations](#7-rag-integrations) | [RAG settings](media/playbook/rag-integrations.png) |
| Coordinate tasks across projects | [Agent Multiplexer](#8-agent-multiplexer) | [Board](media/playbook/agent-multiplexer-board.png) · [Fleet](media/playbook/agent-multiplexer-fleet.png) · [Attention](media/playbook/agent-multiplexer-attention.png) |
| Run work in task worktrees | [Task isolation and queues](#9-task-isolation-and-queues) | [Multiplexer](media/playbook/multiplexer.png) |
| Run RabbitHole without VS Code | [Headless CLI](#10-headless-cli) | [CLI help](media/playbook/cli-quickstart.png) |
| Use the keyboard-driven terminal UI | [Ratatui workbench](#11-ratatui-workbench) | [Workbench](media/playbook/ratatui-workbench.png) |
| Draft and publish a reviewed change | [Spec-to-PR factory](#12-spec-to-pr-factory) | [Factory stages](media/playbook/factory-stage-picker.png) |
| Share sessions across installs | [Shared database](#13-shared-database) | [Storage setup](media/playbook/shared-database-setup.png) |
| Configure external actions | [MCP, browser and Telegram](#14-mcp-browser-and-telegram) | [Agent Resources / MCP](media/playbook/agent-resources.png) · [CLI](media/playbook/cli-quickstart.png) |
| Compare workspace task prompts against checks | [Agent evaluations](#15-agent-evaluations) | [Evals suite](media/playbook/agent-evaluations.png) |

For every runnable SDK and extension example, follow the [examples playbook](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/EXAMPLES-PLAYBOOK.md).
The longer [extension reference](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/vscode/README.md) documents all settings, flags,
resource formats, limits and implementation boundaries.

## 1. Install and first run

![RabbitHole chat in VS Code](media/playbook/chat.png)

1. Install the `.vsix` matching the extension host's OS and architecture from
   **Extensions → … → Install from VSIX**. Reload VS Code after an update.
2. Open a filesystem-backed project folder and trust it. The native worker is
   bundled; the extension does not require Python or the suite server to start.
3. Open the Command Palette and run **RabbitHole: Configure Model Provider**.
   Choose the local Suite relay, a web provider, or an OpenAI-compatible API.
4. For a direct API, enter its HTTPS chat-completions endpoint and model. The
   provider key is stored in VS Code SecretStorage. Use loopback HTTP for local
   inference endpoints. Saving settings does not start a model request.
   Run **RabbitHole: Open Settings** to inspect the extension's full settings.
   To rotate or remove the current endpoint's saved key, run
   **RabbitHole: Remove Stored Provider Key** and confirm the prompt.
5. Run **RabbitHole: Open Chat**. If the Chat view was moved or hidden, run
   **RabbitHole: Reveal Chat View**. Start with a read-only request such as
   “List the top-level files and describe the project.”
6. Review the run confirmation. A new Build run starts with edits and command
   execution off; **Plan** mode also forces both off. No user request reaches
   the provider until you approve the run.
7. Inspect the result, plan and observations. Compare file changes with VS Code
   or Git before continuing.

The suite server's `/relay` page configures the relay's active model. The VS Code
provider wizard configures the extension's route; those are separate settings.
See [get started](https://github.com/BDUG/rabbithole/blob/main/docs/VSCODEGETSTARTED.md) for web providers, local
inference and relay setup.

## 2. Plan, build and review

1. Enter `/plan <task>` in the RabbitHole composer, or select **Plan** beside
   the workspace name. Plan mode can inspect and propose; it cannot edit files
   or run commands.
2. Read the plan and evidence. Treat the proposed plan as reference text; it is
   not a completed change or a verification result.
3. Start a separate Build run with `/build <task>` or switch the mode pill to
   **Build**. The conversation remains visible, but permissions are selected
   for the new session.
4. Enable **Allow edits** only when changes are needed. Enable **Allow commands**
   only when a command is needed, and add exact executable names or paths under
   `codingagent.allowedCommands`.
5. Add scoped reference context before a run with
   `RabbitHole: Attach Workspace Files` or `RabbitHole: Attach Editor Selection`.
   Inspect the selected files or lines in Chat, remove any that are not needed,
   then continue to the run approval.
6. Review the confirmation's workspace, model route, permissions, executable
   allowlist and selected resources. Approve only the work you intend to run.
7. Review each plan, tool observation and changed-file receipt. Configure
   `codingagent.verificationCommands` if completion must depend on exact project
   checks. A model's summary alone is not check evidence.
8. Run `/review [scope]` or **RabbitHole: Run Parallel Reviewer** after the
   change. Review findings and resolve them in a separate Build run.
   For work that benefits from several specialists, run `/consortia <task>`
   after enabling at least two distinct roles in the Multi-Agent drawer. The
   coordinator gathers their bounded reports before it can complete the run.
9. After a long conversation, run `RabbitHole: Compress Conversation Context`
   while no run is active. This enables compact history for future requests and
   reports the retained context size; it does not delete the saved transcript.
10. If response review is enabled before a web-provider request, use
    `RabbitHole: Take Web Provider Response` when the provider response page
    is waiting. For a completed session, run
    `RabbitHole: Inspect Retained Command Output` to review recorded output.

New sessions use the workspace settings for permissions. A selected Agent
Profile can preselect its explicit run defaults. Plan mode remains read-only in
either case. Resuming a saved session uses its saved mode and permissions.

## 3. Sessions, branches and exports

1. Open **Saved sessions** in Chat and select a run. The list shows status,
   summary and pending questions; selecting a session only loads its transcript.
2. Read the transcript and change receipts before choosing **Resume**. A paused
   session retains its permissions and model route; a completed session starts
   a new run instead.
3. Use **Branch** on an eligible session to create an independent chat with a
   workspace snapshot. The branch does not mutate the source session.
4. Use **Restore files** only after reviewing the branch snapshot and current
   workspace changes. Resolve unrelated edits first.
5. Choose **Export result ZIP** or run **RabbitHole: Export Result ZIP** to
   package observed files, command output,
   verification receipts and logs. Review the archive before sharing; it can
   contain project source and command output.
6. To retain a compact lifecycle trace, run **RabbitHole: Export Agent Trail**.
   It saves hashed session-event metadata and omits prompts and tool payloads.
   Verify CLI exports with `rabbithole trail verify FILE`.
7. Enable the machine setting `codingagent.allowDockerAgent`, then run
   **RabbitHole: Run Isolated Docker Agent** for an image with a local agent
   executable. The starter Dockerfile and `agent.json` are in
   `examples/docker-agent/`. Choose a digest-pinned local image; the container
   has no network and can change files under the mounted workspace.
8. Use **Pause** or **RabbitHole: Pause After Current Action** to stop after
   the active built-in action. Use **Stop** or **RabbitHole: Stop Current Run**
   to interrupt. After restart, load the saved session and inspect it before
   resuming; uncertain actions are not automatically replayed.

## 4. Agent Resources

![Agent Resources view](media/playbook/agent-resources.png)

1. Open **Agent Resources** from the Activity Bar, then select the
   **Skills, Agents, Workflows & Tools** view, or run
   **RabbitHole: Open Agent Resources**.
2. Choose **Resources**. Search and inspect skills, personas, workflows and
   tools before enabling or editing them.
3. To add a project resource, use the create/import action and review the
   generated text or JSON before saving. To add a global item, choose the
   global destination deliberately.
4. Use enable/disable controls to filter what the agent can discover. These
   toggles do not grant command, edit, network or filesystem permissions.
5. For remote resources, select a public source, search or paste a URL, inspect
   the fetched draft, then explicitly save it. Discovery does not install or
   execute the fetched content.
6. To connect an MCP server, review its transport and endpoint, then use the
   explicit connect action. Refreshing a connection launches/contact its
   selected server; passive browsing does not.
7. Return to Chat and select the resource for a new run. Skill and persona text
   may be sent as model context, so inspect it before selection.

## 5. Agent Profiles

![Agent Profile editor](media/playbook/agent-profile.png)

1. Open the **Ontology & Harness Profile** view in the Agent Profile container,
   or run **RabbitHole: Open Agent Profile** from the Command Palette.
2. Choose **New profile**, then give it a stable ID, name and short purpose.
3. Add ontology terms to map project vocabulary. Add semantic stages and
   transitions to describe a useful working sequence.
4. Add scoped `must` constraints for required practices and `should`
   preferences for recommendations. Keep these statements concrete and
   reviewable.
5. Select preferred skills, workflows, personas and tools from the available
   catalog. A reference records a preference; it does not install or enable
   that resource.
6. Set **New run defaults** only if you want the profile to preselect edit or
   command permission for new Build runs. The usual run confirmation,
   executable allowlist and per-action checks remain in force.
7. Save the profile, then review it in Chat before starting a new run. The
   profile is planning context, not an executable workflow or policy engine.
8. Use **Save as** to export portable `rabbithole-agent-profile/v1` JSON.
   Validate imported profile files before using them.

## 6. Workflow Designer

![Workflow Designer](media/playbook/workflow-designer.png)

1. Open **Workflow Designer** from Agent Resources or run
   **RabbitHole: Open Workflow Designer**.
2. Choose **New workflow** or start from a reviewed template. Enter a name,
   stable ID, description and typed inputs.
3. Add steps and select their kind and target. Connect dependencies in Table or
   Graph view; both views edit the same workflow.
4. Validate the dependency graph and inspect warnings. Add failure policy,
   condition and timeout values where appropriate.
5. Save to the intended project or global scope. Reopen the saved workflow and
   verify its steps before execution.
6. Export JSON to share a workflow definition. Imported JSON remains inert.
7. To run a native workflow through the local relay, choose **Run in local
   relay**, inspect the pinned revision and requested inputs, then approve the
   run. To publish n8n, review the target URL and transient API key before
   confirming. A save or draft action does not execute or publish it.

## 7. RAG Integrations

![RAG Integrations view](media/playbook/rag-integrations.png)

1. Open **RAG Integrations** from the Activity Bar or run
   **RabbitHole: Open RAG Integrations** from the Command Palette.
2. Select the provider and enter the endpoint, collection/index, namespace and
   retrieval mode. Configure the embedding endpoint/model when content writes
   need embeddings.
3. Save the profile. Keys are stored in VS Code SecretStorage. Retrieval,
   embedding and content-management credentials can be separate.
4. Use the provider's test/refresh action and inspect the returned status before
   activating it. Activation selects the provider configuration; it does not
   start a model run.
5. Stage text files or a folder as source content. Review the file list and
   bounds, then request chunk proposals if needed.
6. Inspect and edit the chunk plan. Select the destination database(s), then
   approve indexing. Remote content writes require explicit confirmation.
7. Enable RAG search for a run and inspect the run approval. The agent's search
   tool is query-only; profile changes and indexing remain host actions.
8. Review remote records and staged content after indexing. Remove obsolete
   records explicitly; old chunks are not silently deleted.

## 8. Agent Multiplexer

![Multiplexer Board](media/playbook/agent-multiplexer-board.png)

1. Open **Agent Multiplexer** from the Activity Bar or run
   **RabbitHole: Open Agent Multiplexer**. The local Board works
   without a tracker account or external task source.
2. Use **Quick task** or `+` to draft a task. Write a bounded goal and inspect
   the selected agent, model, tools, edit/command settings, verification and
   dependencies.
3. Save the task as a draft. Move it into the queue only after reviewing its
   title and permissions.
4. Run a single task or **Queue and run**. Each built-in task follows RabbitHole
   run/resume approval. External CLI tasks require their own launch approval.
5. Review the task's result, changed files, verification receipts and worktree
   status. Approve a result or request changes only after inspecting the
   evidence.
6. Use **Fleet** for cross-project task activity and **Attention** for
   questions, reviews and decisions. These views summarize existing boards;
   they do not merge project work.
7. Run **RabbitHole: Manage Agent Fleets** to create, import, export, activate
   or remove reusable pod and role definitions for the workspace or global
   catalog. Review each role's tools and permission ceilings before enabling
   it for delegated work.
8. Use **Info**, **Projects** and **Config** to inspect team settings and task
   sources. Keep external tracker sync and publishing as explicit actions.

![Multiplexer Fleet](media/playbook/agent-multiplexer-fleet.png)

![Multiplexer Attention inbox](media/playbook/agent-multiplexer-attention.png)

### External Agent Multiplexer MCP access

This feature exposes a narrowly scoped board client to another MCP host. It is
separate from the MCP connections in section 14, which let RabbitHole call tools
provided by another server.

1. Run **RabbitHole: Configure Agent Multiplexer MCP Access** and select the
   workspace board to expose.
2. Name the external agent and read the approval dialog. Its client can read
   that board, add task drafts and update drafts it proposed. It cannot queue or
   run tasks, change permissions or read another workspace.
3. Confirm access. RabbitHole copies the client configuration to the clipboard;
   add it to the external MCP client and connect from that client.
4. To audit activity, run **RabbitHole: Review Agent Multiplexer MCP Receipts**,
   choose the agent identity and inspect its recent write attempts. Investigate
   uncertain outcomes against the board before repeating an operation.
5. To end access, run **RabbitHole: Revoke Agent Multiplexer MCP Access**,
   choose the agent and confirm revocation. Its drafts remain on the board;
   new requests are rejected and prior receipts remain available.

## 9. Task isolation and queues

1. Open a Git workspace and confirm its current changes. Worktree preparation
   starts from a reviewed base; dirty base changes are excluded unless you
   explicitly opt into the supported path.
2. Open a task's **Worktree** settings and select its base: local HEAD, origin
   default branch or a reviewed pull-request head.
3. Review the task-local setup command and environment. Setup scripts are
   executable host processes; a Git worktree is not an OS sandbox.
4. Prepare the task worktree and inspect its branch, files and status before
   launching an agent.
5. For a task queue, review dependencies and make sure independently running
   tasks have distinct prepared worktrees. Enable parallel built-in or CLI mode
   only when intended.
6. Approve each run/process launch. Stop or pause by task ID and inspect
   interrupted work before retrying it.
7. Review the diff and apply selected hunks or merge only after checks pass.
   Close the worktree when it is no longer needed.
8. To change the active task workspace from the editor, run
   **RabbitHole: Switch Workspace or Task Worktree**, choose the project or
   prepared task worktree, then confirm that the displayed root is the one you
   intend to use.

## 10. Headless CLI

![RabbitHole CLI quick help in the VS Code terminal](media/playbook/cli-quickstart.png)

1. From a checkout, build the matching native worker:

   ```sh
   cd codingagentlib/vscode
   npm run build:native
   ```

2. Start a read-only run in an existing project:

   ```sh
   node src/cli.cjs --workspace /path/to/project --mode plan run \
     --goal "Review the deployment flow"
   ```

3. Review the provider, workspace, mode, permissions and selected resources in
   the terminal confirmation. Use `--yes` only when the displayed run is the
   one you intend to approve.
4. For Build, explicitly enable only what the task needs. Commands require
   both `--allow-commands` and an exact executable allowlist:

   ```sh
   node src/cli.cjs --workspace /path/to/project --allow-edits \
     --allow-commands --allow-command npm run \
     --goal "Fix the build and run the project's checks"
   ```

5. List and inspect saved sessions with `sessions`, `show ID`, `changes ID`,
   `output ID` and `review ID`. Resume an incomplete session with
   `resume ID --follow-up TEXT`; saved mode and permissions remain in force.
6. Use `rabbithole --help` for the quick start, `--help=run` for session
   commands, `--help=multiplexer` for board flows, `--help=factory` for the
   factory and `--help=all` for the full option reference.
7. For machine output, use `--jsonl` and read diagnostics from stderr. Do not
   parse the human-readable approval prompts as JSON.

The packaged VSIX includes a host-matched worker. A CLI launched from its
installed extension directory does not need a source checkout. The CLI works
without VS Code, a GUI, Python or the suite relay when configured with a direct
OpenAI-compatible endpoint.

## 11. Ratatui workbench

![Ratatui terminal workbench](media/playbook/ratatui-workbench.png)

1. Build the VS Code package's native worker and terminal binary with
   `npm run build:native`.
2. Open the terminal UI in the selected workspace:

   ```sh
   npm run cli -- --workspace /path/to/project tui
   ```

3. Navigate with the displayed keys among RabbitHole, Agent Resources,
   Workflow Designer, Agent Profile, Agent Multiplexer and RAG Integrations.
4. Choose a curated action or enter a CLI command after reviewing its target.
   The TUI delegates to the CLI, so the existing permission and approval
   prompts still apply.
5. Supply an explicit editor-context file for unsaved buffers or diagnostics;
   those editor-only values are not available in a terminal session.
6. Quit with the displayed quit key. This is a terminal command surface, not a
   complete port of every editor interaction.

## 12. Spec-to-PR factory

![Software factory stage picker](media/playbook/factory-stage-picker.png)

1. In a clean Git repository, write a human-reviewed specification and a
   source-controlled `.github/software-factory-policy.json`.
2. In VS Code, choose **Spec-to-PR factory** from the Agent Multiplexer’s **More
   tools** menu. Local boards offer planning, reviewed draft import and the
   complete run-level pipeline. Shared database boards offer planning, reviewed
   draft import and read-only validation only. Shared-board stage execution is
   still gated until the runner uses the shared run store and two-install/provider
   behavior is qualified.
3. Run `multiplexer factory validate` to check the local specification and
   policy. Resolve validation issues before drafting work.
4. Run `factory plan` to create a requirement map, task DAG and rationale. The
   output is a draft and does not start agents.
5. Review every task, permission, dependency, mapped requirement, check, risk
   and unresolved question. Refine or import the plan only after human review.
6. Authorize the selected task graph against the clean origin base and reviewed
   coverage file. This pins policy/spec/map/base identities and run budgets.
7. Prepare task worktrees, run tasks, integrate approved commits into a
   separate candidate, and verify that exact candidate SHA.
8. Run the separate no-tools review. Inspect its findings and changed files.
9. Publish only after explicit human acceptance and GitHub draft confirmation.
   Reconcile uncertain publication by matching the remote PR to the saved run
   evidence; do not retry an ambiguous create blindly.

The deterministic offline demo is fixture-controlled and offline. It shows the
orchestration shape but is not live-provider, live-GitHub or production-release
qualification. See the [software factory spec](https://github.com/BDUG/rabbithole/blob/main/specs/SOFTWARE-FACTORY-SPEC.md)
and the [source-bound evidence index](https://github.com/BDUG/rabbithole/blob/main/specs/README.md).

## 13. Shared database

![Shared database storage-mode picker](media/playbook/shared-database-setup.png)

1. Run **RabbitHole: Configure Shared Database** and read the storage-mode
   picker. Choose **Shared database** only after reviewing its implementation
   limits and confirming the workspace is backed up.
2. Choose a supported document/vector/graph provider and create its database
   endpoint and credentials outside the workspace.
3. Configure the exact provider, endpoint, namespace and environment-backed
   key. Use HTTPS for remote hosts.
4. Run **Verify** and inspect the provider capabilities and namespace before
   enabling shared storage.
5. Back up the current local sessions, Multiplexer board and workspace before
   migrating. Run **RabbitHole: Migrate Local Data**, review its file/task
   counts and byte estimate, then confirm only if the preview matches what you
   intend to share. Local source data is retained.
6. After migration completes, run
   **RabbitHole: Open Database-Backed Workspace**. Review the active URI and
   sync status. Run **RabbitHole: Sync Shared Workspace Now** after saving open
   files and stopping active runs to pull and publish eligible local changes.
7. If a revision conflict is reported, run
   **RabbitHole: Resolve Shared Workspace Conflict** and inspect the competing
   revisions before selecting or merging a resolution. Prior revisions remain
   archived.
8. **RabbitHole: Open Local Workspace Mirror** switches editor file access
   back to the local mirror; shared database mode and background synchronization
   remain enabled. To disable shared storage, instead run **RabbitHole:
   Configure Shared Database**, choose **Local files**, inspect any reported
   conflicts, and confirm the local copy. The database records remain retained.

The implementation has current-host coordination evidence; multi-install
production qualification remains open. See the [shared-store specification](https://github.com/BDUG/rabbithole/blob/main/specs/REMOTE-WORKSPACE-STORE-SPEC.md)
before using it for concurrent production writes.

## 14. MCP, browser and Telegram

![MCP server controls in Agent Resources](media/playbook/agent-resources.png)

### MCP connections

1. Open **Agent Resources → Resources → MCP** and inspect the server name,
   transport and endpoint.
2. For stdio, review the executable and literal arguments. Connect only a
   server you trust; a connection can launch that process.
3. Refresh its tool catalog and inspect tool names/descriptions. Enable only
   connections needed for a run.
4. When a model proposes a remote tool call, review the exact server, tool and
   arguments. Run-level `--yes` or confirmation does not approve each call.
5. Revoke unused access and review receipts where available.

### Browser tools

1. Enable the browser tools required for a task and select them explicitly.
2. Review every navigation, click, fill, screenshot or replay prompt in VS
   Code. Treat page text and screenshots as untrusted input.
3. Check the resulting receipt and screenshot before using it as evidence.
   Browser login cookies and profiles are not shared with the workspace.

### Telegram bridge

1. Run **RabbitHole: Connect Telegram** and follow the pairing and token
   prompts. Keep the token in the configured secret/environment source.
2. Read the pairing status locally and pair the intended Telegram account.
3. Use status or task queries to confirm the bridge. Phone-originated run and
   resume requests still require local terminal approval.
4. Run **RabbitHole: Disconnect Telegram** when finished. One poller may own a
   storage directory at a time; the token itself stays in the environment.

## 15. Agent evaluations

![Agent Multiplexer Evals tab with a saved suite and deterministic check](media/playbook/agent-evaluations.png)

1. Open **RabbitHole: Open Agent Multiplexer**, then select **Evals**. The tab
   shows saved suites, workspace storage mode and prior run reports.
2. Select **New suite**. Enter a short name and description. Choose an available
   built-in agent and provider, or keep the workspace defaults. A model override
   is optional.
3. Give the first case a title and a clear prompt. Add one or more exact
   verification commands as JSON. For example:

   ```json
   [{"name":"Tests pass","command":"npm","args":["test"],"cwd":".","timeout":120000}]
   ```

   Executables and arguments are literal. Use a meaningful command already
   allowed by the workspace, and keep `cwd` inside the project.
4. Add cases for the behaviors you want to compare. Each case must have at
   least one named check. Save the suite. Creating, editing, importing or
   exporting a suite does not start a model or command.
5. Select **Run** on the saved suite when the project has a committed Git base
   and the board is idle. Read the confirmation: every case uses a separate
   task worktree from the same commit, uncommitted files are excluded, and no
   result worktree is merged automatically.
6. Approve each normal task run and its commands using the same workspace trust,
   task permissions and executable allowlist as other Multiplexer tasks. Evals
   does not grant edits, commands or tools on its own.
7. Expand the new history entry. Review each pass/fail/incomplete result and
   check receipt, then use **Open task** to inspect its task details or saved
   session. Only a completed task with current passing receipts for every check
   counts as passed; a task summary is not a score.
8. Edit the suite and run it again to compare a new attempt. Earlier reports
   keep their original prompts, checks, base commit and task links. Review any
   generated worktree changes from the Board before integrating them.
9. Use **Export** to share only the suite definition, or **Import JSON** to
   create fresh suite and case IDs. Run history, transcripts, credentials and
   worktree paths are not included. Local and shared workspace storage are
   separate; local suites are not silently copied into shared storage.

## Troubleshooting checklist

- Provider errors: check the full endpoint path, transport, selected model and
  SecretStorage key. For the suite relay, confirm its active model in `/relay`.
- No extension views: trust the filesystem workspace, reload the window, then
  run **View: Reset View Locations** and reopen the view from the Command
  Palette.
- Native worker failure: install the VSIX for the extension host's OS/CPU or
  run `npm run build:native` from `codingagentlib/vscode`.
- Command denied: confirm Build mode, the session's saved command permission,
  the exact executable allowlist and per-action review setting. A configured
  allowlist does not itself permit command execution.
- RAG returns no results: check the active profile, collection/namespace,
  embedding dimensions, staged source records and minimum-score filter.
- Worktree conflict: stop launches, inspect Git status and task receipts, and
  resolve conflicts before applying hunks or merging.
- Shared database conflict: compare revisions and use the explicit conflict
  resolver; do not overwrite a newer record based on a stale screen.
- Need more detail: see the [extension reference](https://github.com/BDUG/rabbithole/blob/main/codingagentlib/vscode/README.md), the
  [CLI specification](https://github.com/BDUG/rabbithole/blob/main/specs/VSCODE-CLI-SPEC.md) and the
  [observed qualification report](https://github.com/BDUG/rabbithole/blob/main/specs/APPS-STATUS-REPORT.md).

## Refresh the screenshots

1. Build the VSIX for the host OS and architecture. On Linux x64, from
   `codingagentlib/vscode`, run
   `npm run package -- --out ../../dist/vscode/codingagentlib-linux-x64-0.30.0.vsix`.
2. From the repository root, capture the installed package with an isolated
   VS Code profile:

   ```sh
   node scripts/capture-vscode-playbook.cjs \
     --cli /path/to/code-cli \
     --electron /path/to/code-executable \
     --vsix dist/vscode/codingagentlib-linux-x64-0.30.0.vsix
   ```

3. Review the packaged images under `media/playbook/` and update their
   references if feature names or view layouts change. The capture script uses
   temporary user-data and extension directories, removes common provider and
   agent credentials from the editor environment, and does not install into the
   normal VS Code profile.
