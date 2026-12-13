# Agent workflow designer in the Client

Open [the editor](index.html) directly, choose **Agent workflow designer** in the
shared skill catalog, or open it from the coding agent header. The canvas lets
you compose Agent roles, revision-pinned Skills, native Tools and MCP server/tool
references, connect prerequisites, and edit arguments. Drag cards, use Undo/Redo,
and select cards with Enter or Space. **Ask Coding Agent to refine this workflow**
places a design request in the chat draft; review and send it yourself. The agent
is asked to return JSON and not run steps or make workspace changes.

`rabbithole-agent-workflow/v1` stores ordered steps with IDs, kinds, resource
references, arguments and dependencies. MCP references use `server-id/tool-name`;
connection details and credentials are never included. Agent and Skill steps
remain references to separately managed resources. Definitions are inert while
editing, saving, importing or exporting. This composition format is not accepted
by the Client's executable tool runner.

**Export for Configurator recipes** creates a portable
`rabbithole-resource-profile/v1` bundle containing the selected workflow. Put the
bundle under the repository's `profiles/resources/` directory, refresh the
Configurator profile library, and select the workflow ID in a recipe. The
Configurator validates the workflow reference and keeps the bundle as inert data.
VS Code can load the same resource profile and open the workflow in its native
designer. Imported agent and skill references still need their own resources in
the destination library. The export refuses credential-like fields and workflow
content over 64 KiB.

The legacy `suite-tool-workflow/v1` and `/v2` formats still round-trip through the
Client's permission-checked sequential tool runner. Their existing revision
library remains limited to executable tool workflows; compositions with Agent or
MCP steps stay as local drafts or portable resource-profile exports.

Native `codingagentlib/skill-flow-v1` JSON preserves layout and the original
downstream skill scope. `codingagentlib/skill-flow-v2` also represents skills
scoped to the next tool steps only; older editors reject that format. Import/export of
`suite-tool-workflow/v1` (plain steps) or `suite-tool-workflow/v2` (skill pins) connects the editor to the existing coding runtime.
Whole-value `$input` and `$step` references remain data; no expression or shell
string is evaluated. `$step` dependencies participate in cycle detection even
when no arrow was drawn. New skill nodes propagate pinned ID/revision prerequisites
to downstream tool steps by default. The inspector can limit a skill to the next
tool steps on each path. Workflow imports use that narrower scope for each
declared pin, so import/export does not add requirements to later steps. The Python coding runtime checks that each skill is
still enabled and at that exact revision immediately before dispatch, including
after a pause. Skills are reference procedures; they never grant permissions.

When opened from an agent session, **Load workflow** and **Save workflow revision**
use a same-origin, per-editor bridge restricted to those two operations. The
session must remain the same and the agent must be stopped. Saving uses the
inspected revision; conflicts preserve the draft. New IDs start at revision 0.
Saving/importing/editing does not execute any step. Read the saved workflow in the
current session before an explicit `workflow_run`; executable allowlists, file
hashes, cancellation, batching and normal permissions still apply. Definitions
with skill pins use the v2 format so older runtimes reject them before execution.
Check `workflowContracts`/`workflowFeatures` in runtime health before transfer.

Library saves preserve the inspected workflow's enabled/disabled status. Use the
workflow manager to change that status explicitly. Load replies cannot replace
newer diagram edits or pending fields, and replies from a changed host session
or a newly running agent are rejected. Save acknowledgements are checked against
the submitted ID, revision, definition and status; edits made during a save remain
visible as changes to the current workflow.

An uncertain save blocks another normal save until **Load workflow** reconciles
the stored revision. If a new-ID creation was uncertain and the ID is still
missing, **Retry creation only if ID is missing** performs an explicit revision-0
write. A concurrently created/existing ID rejects that retry. These operations
never run a workflow.

The editor validates input defaults against their declared JSON types, finite
JSON values, result-check operations and RFC 6901 pointers before applying edits.
Imported sequential workflows must reference earlier steps and declared inputs.
The shared `codingagentlib/conformance/workflows-v2.json` fixtures exercise both
the graphical JavaScript importer and the Python runtime validator. Invalid
fields stay in the draft and cannot be exported or saved as a runnable workflow.

The standalone page keeps a local draft and exports JSON. Its agent-library
controls are disabled outside an agent-owned iframe. No keys or model settings
are included in exported flows. Bounds: 64 nodes, 256 explicit links, 500 KB of
JSON. The legacy runner processes at most 16 steps per batch and may pause
between them.

**Download embeddable result** creates a static HTML/SVG illustration without
scripts, storage, model calls or agent access. Serve the exported file and embed
it with `<iframe sandbox src="procedure.flow.html" title="Skill flow"></iframe>`.
Keep the native JSON alongside it when further editing is needed.

**SVG result** exports an ordinary image asset that can be imported by other
browser clients accepting SVG images. Keep source JSON for editable interchange.

## Applied values and editor drafts

Step and flow-setting edits remain drafts until **Apply step**, **Apply flow
settings**, or **Apply all pending fields** succeeds. Apply all validates every
pending value together, so a newly named input and a reference to it can be
applied atomically. Invalid JSON or dependencies preserve all field drafts and
the last applied diagram. Switching cards and moving the canvas keep drafts.
Saving/exporting, replacing the flow, and Undo/Redo ask you to apply or discard
pending fields first; they never silently export old values.
Discarding pending fields or a recovered draft asks for confirmation before the
local recovery copy is removed.

Unapplied fields are kept locally and restored after reload. Agent-hosted drafts
are scoped to the active session, separately from standalone drafts. Closing the
embedded editor explains pending-field recovery; it waits for an active library
request to finish. Library waits are bounded; a timed-out save is reported as
uncertain and must be reconciled by loading the library before retrying. Browser storage failures are visible and an applied flow can
still be downloaded. If a recovered draft belongs to a different saved base,
**Recover saved draft** lets you inspect it explicitly instead of replacing the
current flow automatically. Drafts are editing data and are never executed.
