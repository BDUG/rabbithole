# automatextiX Flow Designer Specification

## Scope

automatextiX is the suite's visual workflow editor and explicit, foreground
workflow runner. It provides a Visio-style canvas for building directed acyclic
graphs from configured task nodes. It is not a background scheduler or a hosted
workflow service. The canvas supports zoom, pan, fit, multi-selection and
keyboard navigation; an interactive minimap shows graph structure and the
current viewport, supports pointer recenter/drag and keyboard navigation, and
updates after graph edits, resize and zoom.

## Task and configuration contract

- Every workflow uses versioned JSON, stable node and edge IDs, validated node
  types, bounded graph size, acyclic connections and safe JSON import/export. The
  downloadable JSON Schema describes the current node config defaults, enums and
  bounds; runtime validation remains authoritative for references and cycles.
- Connections may optionally define a bounded field mapping from each incoming
  item to a new object. Mapping values support the same typed `{{ item.path }}`
  expressions as node fields; blank mapping preserves the original item. Each
  outgoing connection maps its own copy, so branches cannot mutate or overwrite
  one another's input. Invalid keys, non-JSON values and mappings above 8 KB or
  64 top-level fields are rejected on save and import.
- Workflow definitions are inert when imported. Only the user's explicit Run
  action may start execution; AI proposals and imports never run a workflow.
- Before any AI, Agent, HTTP or Web request, Run summarizes the configured relay/API
  destinations and discloses the prompts, input data, pinned skill context and
  configured request headers that may be sent. A separate affirmative consent is
  required for that run; URLs using item templates may vary per input. The
  confirmation identifies service origins and redacts paths, query strings and
  embedded credentials.
- Tool execution is represented by explicit workflow nodes. HTTP requests,
  virtual-disk operations and allowlisted command execution retain their own
  configuration and runtime guards. AI chat calls do not gain tool execution
  from a profile, instruction or skill document.
- Command nodes select `host` or `docker` execution. Existing version 1 flows
  without an execution field default to `host`. Both modes require a server
  executable allowlist and per-run confirmation. Docker mode is advertised only
  when the server operator configured one locally available SHA-256-pinned image;
  it runs with network disabled, resource/output/time limits, non-root identity,
  read-only container root and the configured workspace mount. It does not expose
  the Docker CLI as a model command. The image must provide `python3` for an
  in-container watchdog that stops a task after the relay/client process is lost.
  Host mode remains an explicitly disclosed server-account execution boundary,
  not a sandbox.
- AI task nodes may configure an agent name/role, agent instructions, skill
  guidance, relay provider profile, pinned profile revision, prompt, context,
  output field and bounded rounds/time. A blank profile selects the relay's
  active provider. Selected profile IDs/revisions are public routing metadata;
  credentials remain on the relay.
- AI tasks may pin up to 20 suite-catalog skill revisions by content hash. The
  browser resolves each selected revision from the local suite skill catalog
  only during explicit execution; the relay validates and bounds the inline
  `sessionSkills` context before adding it to the request. Missing or changed
  skills fail the task before provider inference.
- Skill guidance is model context only. It does not execute, authorize tools,
  or grant filesystem, network or command access. Imported skill content remains
  untrusted input.
- Existing version 1 flows without the added AI task fields remain valid and
  receive defaults. Profile revision pinning is optional; when supplied, the
  relay must reject a stale revision rather than silently switching providers.
- Agent task nodes invoke the shared coding-agent loop and create a durable
  local runtime session for each input item. They select tools from the live
  `/api/agent/health` catalog, including each tool’s advertised edit/command
  permission categories. The node adapter rejects tools outside the saved
  allowlist, requires the matching node permissions, and fails closed if the
  runtime omits permission metadata. The server remains the final permission
  authority.
- Agent task nodes can pin an agent profile persona, relay model profile and
  revision, and up to 20 revision-pinned catalog skills. They configure edit and
  command permissions separately, plus bounded planning steps, tool calls and
  runtime. Enabling either write permission requires an explicit confirmation
  at Run time. Waiting, incomplete or failed sessions stop downstream nodes and
  retain a session receipt for inspection.
- Agent-task timeout and user cancellation send one bounded cancellation request
  to the durable runtime session. The server changes only running sessions to
  paused under the session lock; canceling an already completed or paused
  session is a no-op. The browser does not wait more than 2.5 seconds for this
  cleanup request, and a missing acknowledgement is reported as unconfirmed
  while retaining the session ID for inspection. The run receipt identifies the
  session and distinguishes a task timeout from cancellation; dependent nodes do
  not execute.
- Agent task prompts, selected skills and workspace observations may contain
  private data. The adapter permits HTTPS relay origins and localhost HTTP only;
  it rejects remote cleartext HTTP and relay URLs with credentials, paths,
  queries or fragments before creating an agent session.
- Pinned skills resolve and validate before session creation. Any later setup,
  model or tool failure sends the same bounded cancellation request to the
  durable session. A cleanup timeout must not block workflow completion or be
  presented as a confirmed stop.

## Runtime and performance invariants

- A run acquires a single-run lock before asynchronous runtime preflight. Run
  setup cannot be duplicated by repeated clicks, and workflow mutation stays
  visibly disabled until the run starts or setup is canceled/fails.
- The Agent inspector may cache the displayed tool catalog briefly and dedupe
  concurrent reads; Run preflight must always re-fetch the live server catalog
  before checking selected tools and permission categories.
- Stop cancels supported in-flight work and prevents later nodes from starting.
  Completed external side effects are reported and are not represented as
  rollbackable.
- The run-wide execution deadline is independent of per-node timeouts. Its
  default is five minutes; callers may set a bounded budget from 100 ms through
  one hour. Reaching it cancels the active supported operation, marks the run
  canceled and prevents downstream nodes from starting.
- Inputs, outputs, request counts, timeouts, file sizes and graph sizes remain
  bounded by native validation and runtime limits. Serialized run receipts have
  a 2 MB ceiling; overflow fails the active step and omits that step’s oversized input/output;
  earlier receipts and committed side effects remain available for inspection.
- Before starting Agent sessions, the runner validates every rendered per-item
  prompt and verifies the minimum setup/model request budget for all sessions
  in that node. This prevents predictable budget exhaustion or a later invalid
  prompt from leaving a partially executed item batch.
- HTTP, Web and Command nodes preflight their exact per-item request count;
  AI nodes preflight one generation per item plus uncached pinned-skill reads.
  If a node cannot fit its minimum call budget, it makes no calls of its own.
- HTTP and Web nodes may process independent input items with a configurable
  concurrency from 1 to 8. The default remains 1 for existing workflows and
  side-effect ordering; results retain input order. A failure prevents queued
  items from starting, waits for already-started requests to settle, and then
  fails the node and run. The existing per-item timeout and run cancellation
  apply to every in-flight request.
- Execution results retain per-step status and available input/output receipts.
  The run-level sideEffects ledger summarizes committed workspace file writes and
  created durable Agent sessions, including when a later step fails or is
  canceled. It is derived from step outputs and does not imply rollback. A failed
  task stops dependent work and remains inspectable/exportable.
- Canvas editing remains local-first and responsive for the supported graph
  limits; saving and recovery must preserve user-authored IDs and configuration.
  The minimap resolves edge endpoints through one per-render node index so its
  path generation is linear in graph nodes and edges, not repeated node scans.
  Auto-layout validates its dimensions and assigns collision-free rows by
  occupied horizontal intervals, avoiding graph-wide rescans as columns fill.
  The previous successfully validated workflow remains recoverable through the
  dedicated recovery export when a later localStorage write fails. Malformed raw
  workflow data remains available through the malformed-save recovery export and
  must not replace the last-known-good workflow slot.
  Pointer-driven canvas movement coalesces visual updates to at most one graph
  render per animation frame and flushes the latest pointer position before a
  drag is saved or canceled.
  Pointer and keyboard multi-selection support group movement; align-left and
  align-top apply one undoable position edit to the current selection. Duplicating
  a selected subgraph preserves task config and internal edges with fresh IDs,
  while enforcing graph bounds and the single-trigger invariant.
- Nodes, ports and edges are keyboard-focusable with visible focus and spoken
  names. Keyboard users can select nodes/edges, connect ports and access the
  same inspectors and deletion controls as pointer users. Shift+Enter adds a
  focused node to multi-selection; arrow keys move the selected group (Shift+Arrow
  moves one canvas unit) and are recorded as one undoable edit.

## Production acceptance

- Import/export, malformed-save recovery, storage-quota failure reporting, graph
  validation, task configuration, HTTP/Web concurrency bounds, ordered results and
  failure behavior, per-edge mapping validation and branch isolation, explicit
  run/stop, network data disclosure and consent, stale model pin rejection,
  provider errors, and tool permission boundaries have deterministic regression coverage.
- Browser qualification covers canvas editing, inspector configuration,
  responsive layout, max-size graph rendering, keyboard operation and run
  receipts, inert hostile imported names and log data, and
  real relay/virtual-disk/command boundaries with controlled fixtures. It does
  not imply live provider quality or scheduled execution.
- The command inspector exposes the selected execution mode, and run confirmation
  identifies host permissions or the pinned Docker image. Runtime preflight rejects
  Docker mode when the host has not configured the sandbox. Timeout, cancellation,
  stdin and output-limit receipts are preserved in both modes. A pinned-image
  process-loss acceptance case is provided by
  `python3 scripts/verify_docker_watchdog.py --image <sha256-pinned-image>`; it kills
  the relay-side client and verifies the task container exits and is removed after
  its in-container deadline. Run it against each image proposed for release.
- `AGENT_DOCKER_IMAGE=<sha256-pinned-image> node
  webapps/automatextiX/agent-task-docker-integration-browser-test.cjs` exercises the full
  Flow Agent-task route against the host-configured Docker isolation. It requires
  Docker plus the local pinned image and verifies the non-root command receipt,
  workspace readback, fresh verification after the generated file is observed,
  and durable completed-session receipt. The test mocks the model response only;
  the Flow Designer, relay, runtime, and container command execute for real.
- User-facing documentation and `codingagentlib/apps.md` describe the actual
  node capabilities and execution requirements. `specs/APPS-STATUS-REPORT.md`
  records only observed qualification results.
