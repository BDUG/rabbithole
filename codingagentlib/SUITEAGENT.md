# The suite coding-agent protocol

`suite-coding-agent/v1` is the JSON conversation between a coding model and its host: **inspect → choose an action → execute → observe → verify → repeat**.

The **model proposes**; the **runtime performs and records**; the **host controls access**.

## How one turn works

```mermaid
flowchart LR
  H[Host builds current request] --> M[Model returns one JSON reply]
  M --> V[Validate identity, reply and permissions]
  V --> A[Execute the requested tool]
  A --> O[Record the real observation]
  O --> H
  V --> Q[ask: wait for user]
  V --> D[done: check completion evidence]
```

| Part | Responsibility |
| --- | --- |
| Host | User goal, workspace, model connection, permissions, review and limits |
| Model | Public plan, next action, focused question or final summary |
| Runtime | Validate, run tools, protect file revisions, retain results and session history |
| Provider adapter | Carry requests/replies through an API, relay or supported browser host |

**One normal coding turn requests one action.** Optional orchestration and tool availability depend on the host; never assume another SDK exposes the same features.

## What the model receives

| Request field | Plain meaning |
| --- | --- |
| `protocol` | `suite-coding-agent/v1` |
| `sessionId`, `step` | Current conversation ID and reserved numeric turn |
| `goal` | The user's task |
| `workspace`, `permissions` | Target workspace and allowed operations |
| `tools` | Current tool names, argument definitions and descriptions |
| `events` | Recorded user messages, plans, actions, observations and feedback |
| `instructions`, `responseSchema` | Behavior rules and the required reply shape |
| `tasks` | Current task plan, when used |

The current `responseSchema` is authoritative; copy its `sessionId` and integer `step` exactly. Browser requests may also supply `responseIdentity`; old events contain old IDs.

| Optional context | Purpose |
| --- | --- |
| `workingBrief`, `cycle`, `decisionGuidance` | Recorded progress, unresolved failures and suggested next steps |
| `planning`, `toolDiscovery` | Task readiness and currently advertised tools |
| `projectInstructions`, `localSkills`, `localWorkflows` | Scoped guidance and reusable procedures |
| `workingMemory`, `agentMemory`, `projectKnowledge` | Recalled information and project reference data |
| `appContext`, attachments, `multimodalReferences` | Open app state and media references |
| `verificationFreshness`, review feedback | Whether earlier checks still apply; outstanding review issues |
| `executionBudget`, `historyView` | Host checkpoints and information about selected/shortened history |

These fields vary by host; reference data, remembered claims and suggested actions grant no permissions and prove no tool execution.

## What the model returns

Return **one JSON object**, without surrounding commentary.

| Field | Rule |
| --- | --- |
| `sessionId`, `step` | Match the current request, preserving JSON types |
| `status` | `act`, `ask` or `done` |
| `plan` | Short public explanation of the next step |
| `action` | `{ "tool": "name", "args": {} }` for `act`; `null` otherwise |
| `question` | Focused question for `ask` |
| `summary`, `verification` | Final result and actual checks/limitations for `done` |
| `outcome` | `complete`, `partial` or `blocked`; supply explicitly when finishing |
| `expectation`, `reflection` | Optional expected result and adjustment based on observations |
| `tasks` | Optional task list; up to 30 tasks, stable IDs and one active task |

With task dependencies, use an acyclic `dependsOn` list, finish prerequisites first, and bind each `action.taskId` to the ready `in_progress` task. Optional `action.checks` assert result fields using `equals`, `contains` or `exists`.

**`done` means the model stops; `outcome` says how much was achieved.** The host may reject completion when required evidence is missing.

## A complete small exchange

Task: **Read `hello.txt` and report its content.** The file contains `Hello` followed by a newline; edits and commands are disabled.

The host sends the complete request; the relevant identity is `sessionId: "demo"`, `step: 1`, with `read_file` advertised.

**1. Model → runtime: request a read**

```json
{
  "sessionId": "demo",
  "step": 1,
  "status": "act",
  "plan": "Read the file.",
  "action": { "tool": "read_file", "args": { "path": "hello.txt" } }
}
```

**2. Runtime → history: actual observation**

```json
{
  "kind": "observation",
  "value": {
    "id": "demo_1",
    "tool": "read_file",
    "ok": true,
    "result": {
      "path": "hello.txt",
      "text": "Hello\n",
      "hash": "66a045b452102c59d840ec097d59d9467e13a3f34f6494e539ffd32c1bb35f18",
      "done": true
    }
  }
}
```

IDs are normalized and paging/memory metadata is omitted here; the host sends the recorded observation in the next request, with `step: 2`.

**3. Model → runtime: finish**

```json
{
  "sessionId": "demo",
  "step": 2,
  "status": "done",
  "plan": "Report the observed content.",
  "action": null,
  "outcome": "complete",
  "summary": "hello.txt contains Hello followed by a newline.",
  "verification": ["Read hello.txt; no edits requested."]
}
```

**4. Python `Agent.run()` → caller: terminal result**

```json
{
  "status": "complete",
  "outcome": "complete",
  "summary": "hello.txt contains Hello followed by a newline.",
  "sessionId": "demo"
}
```

The terminal result is separate from the model reply and recorded tool observation.

## Run that mechanism yourself

From the repository root, run this Python example; it needs no API key or live model.

```python
from pathlib import Path
from tempfile import TemporaryDirectory
from codingagentlib import Agent


def model(request):
    reply = {
        "sessionId": request["sessionId"],
        "step": request["step"],
        "plan": "Read the file.",
        "action": None,
    }
    observations = [e["value"] for e in request["events"]
                    if e["kind"] == "observation"]
    if not observations:
        return {**reply, "status": "act", "action": {
            "tool": "read_file", "args": {"path": "hello.txt"}}}
    observed = observations[-1]
    assert observed["tool"] == "read_file" and observed["ok"]
    assert observed["result"]["text"] == "Hello\n"
    return {**reply, "status": "done", "outcome": "complete",
            "plan": "Report the observed content.",
            "summary": "hello.txt contains Hello followed by a newline.",
            "verification": ["Read hello.txt; no edits requested."]}


with TemporaryDirectory() as folder:
    Path(folder, "hello.txt").write_text("Hello\n", encoding="utf-8")
    with Agent(folder, remember_sessions=False) as agent:
        result = agent.run("Read hello.txt and report its content.", model,
                           allow_edits=False, allow_commands=False)
        print(result)
```

Replace `model(request)` with your provider callback for real model use; keep identity, validation and execution in the host/runtime. For manual turn control, Python exposes `start()` → `next()` → `submit()`; `run()` drives that cycle.

## Rules that make execution reliable

| Situation | Required behavior |
| --- | --- |
| Invalid JSON, stale identity or invalid action | Reject; record feedback; reserve a fresh turn for repair |
| File edit | Read first; use the returned SHA-256 as `expectedHash`, or `"missing"` for a new file |
| Revision conflict | Re-read and replan while preserving concurrent edits |
| Command | Require permission and an allowed executable; pass literal arguments |
| Tool error, nonzero exit or failed result check | Inspect the observation; fix the cause before retrying |
| Paged result | Follow returned cursors; command-output offsets are bytes, file-read offsets are characters |
| Changed files after a successful check | Run fresh meaningful verification; old evidence may be stale |
| `ask` | Wait for needed user input; no action executes |
| Stop, timeout or uncertain interrupted action | Inspect retained state/receipts before retrying; cancellation proves no rollback |
| Resume or follow-up | Continue from stored history and current instructions; discard superseded plans |

File-tool edits take effect on disk when authorized; arbitrary command side effects have no automatic rollback. Commands use host OS permissions unless a separate sandbox is configured.

## Which protocol is which?

| Name | Used for |
| --- | --- |
| `suite-coding-agent/v1` | Coding-model requests, action proposals and feedback loop |
| `codingagentlib/sdk-v1` | Separate generic SDK contracts and host-supplied tools |
| `codingagentlib/1` | Worker stdin/stdout RPC: `id`, `method`, `params`, result/error |
| HTTP chat, MCP, A2A, ACP | Provider or external integration transports with their own contracts |

Sharing a model or transport does not make these formats interchangeable; Python and native Rust session files are also independent.

## Source and deeper examples

- [Protocol instructions and response schema](protocol.json)
- [Browser coding loop](javascript/loop.js), [Python driver](python/agent.py), [native Rust runtime](rust/src/runtime.rs)
- [Integration choices](README.md#howto), [app tools and requirements](apps.md)
- [SVG edit: requests, hashes, edits and verification](../docs/coding-agent-book/SVG-EDITING.md)
- [Coding Agent integration chapters](../docs/coding-agent-book/README.md)
