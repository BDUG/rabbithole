# Agent Fleets, Pods, Isolation and Trails

## Scope

Define the shared contract for managing groups of agents in the SDK, VS Code,
and the headless CLI. A fleet contains pods; pods contain bounded agent runs.
Agents retain the permissions and runtime supplied by their host. Fleet
membership does not grant filesystem, command, network, or provider access.

## Invariants

- Model/provider callbacks, tools, credentials and execution permissions remain
  host supplied. SDK fleet coordination never manufactures capabilities.
- Fleet, pod and agent identifiers are unique within their parent; concurrency,
  agent counts, call budgets and elapsed time are bounded.
- VS Code and CLI role policies assign each enabled role to one enabled named
  pod. A delegated task's optional pod ID must match its configured role's pod;
  saved session policy pins the role/pod assignments for resume.
- Cancellation is propagated to active agents. Failed/uncertain child work is
  recorded and is not replayed automatically.
- Results remain separate until a host explicitly reviews and integrates them.
- Isolation is opt-in. Docker mode requires a digest-pinned approved image,
  network disabled, non-root execution, resource bounds and a narrowly mounted
  workspace. Workspace writes remain visible and mutable.
- Agent Trails are append-only event sequences with stable IDs and integrity
  verification. Hash chains detect accidental or partial mutation; they are not
  signatures and do not prove event truth.
- Trail events must avoid credentials and unbounded prompt/tool payloads. Storage,
  encryption, retention and access control belong to the host.
- The existing VS Code Multiplexer Fleet is a cross-project task activity view;
  it does not represent this agent fleet domain.

## Current acceptance status

The JavaScript, Python and Rust SDKs implement bounded callback fleets/pods,
portable fleet-definition validation/registration and the hash-chained Agent
Trail format. JavaScript, Python and Rust provide opt-in Docker command
adapters. VS Code and CLI share workspace-local JSON
definitions in `.rabbithole/agent-fleets/`, and also support reusable global
definitions under VS Code `globalStorageUri/agent-fleets` / the CLI's explicit
`--global-storage` root. Global and workspace definitions remain separately
scoped. The CLI supports listing, inspection, import/export, deletion and
`run --fleet ID [--fleet-scope global]`, while VS Code can create,
import/export, activate and delete definitions in either scope.
VS Code and CLI export metadata-only Agent Trails from native session histories
through `vscode/src/agent-trails.cjs`; the CLI verifies exported chain integrity.
VS Code's current group delegation and CLI `--multi-agent` policies remain
host-specific. Their role policies now support named pods, role-to-pod assignment
and pod-validated task dispatch and load the selected portable fleet policy.
The CLI exposes the Docker adapter as `isolated-agent`; VS Code
exposes **RabbitHole: Run Isolated Docker Agent**. Both require an installed
local digest-pinned image and mount only the selected local workspace. They stop
the agent command at a bounded deadline and redact output in the editor surface.
VS Code additionally requires the machine-scoped
`codingagent.allowDockerAgent` setting (false by default) and confirms each
launch. `codingagent/vscode/examples/docker-agent/` documents the default image
build and command configuration; its base must be reviewed and pinned before
building a final image. The setting is part of the VS Code manifest's standard
configuration capture; it contains no credentials.
Cross-project fleet lifecycle management is implemented through the global
definition catalog. Remote-provider connectivity for containerized agents
remains open. Imported role text remains ordinary prompt
configuration; each host continues to enforce its own executable, edit,
network and model-routing permissions.

The SDK adapter must be verified for malformed fleet bounds, concurrency,
failure/cancellation receipts, trail tampering, Docker argument safety, missing
Docker, timeout and output limits before claiming runtime qualification. The
three Docker adapters have fake-runtime coverage for bounded output, timeout,
and explicit named-container stop/removal. A live Docker daemon/image run remains
unqualified in environments where Docker is unavailable.
