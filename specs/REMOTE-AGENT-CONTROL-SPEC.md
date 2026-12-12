# Remote Agent Control Plane and Task Sandboxes

Status: self-hosted service, task API, queue, and responsive PWA are implemented.
Rootless Docker runtime and public mobile deployment qualification are pending.

## Goal and scope

Provide an always-on, self-hosted control service for durable coding tasks. A
browser or phone may disconnect without stopping a task. Each run gets a clean,
task-specific workspace and an isolated container. A responsive PWA can inspect
status, answer an agent question, stop work, and review a bounded diff.

The service is a separate host from the suite's loopback-only desktop relay. It
does not expose `/api/agent` or turn the shared workspace database into an
execution queue. The initial deployment is single-user and single-node, with a
bounded worker pool (two task containers by default, configurable from one to
eight) and an administrator-registered local Git checkout as the source for
task clones. A later runner adapter may target per-task cloud VMs or managed
containers without changing the task API.

## Runtime and trust boundaries

- The host owns the workspace registry, task database, provider endpoint and
  provider API key. The PWA receives no provider credential.
- The host creates a clean clone from a registered, clean Git checkout. Clients
  cannot supply an arbitrary filesystem path, clone URL, container image, command
  allowlist, or network policy.
- Docker operations target a local Unix socket with a minimal environment; remote
  endpoints are rejected, and controller provider or pairing credentials are
  never forwarded to the Docker CLI.
- The worker container runs the Coding Agent loop and repository tools. It has a
  read-only root, no Linux capabilities, no network, bounded memory/CPU/PIDs and
  only the task workspace, task session state, read-only SDK source, and a
  per-run model-broker Unix socket mounted into it.
- Each task has its own clone, session directory, container, broker socket and
  model-call budget. The configured pool limit bounds aggregate active runs;
  containers retain their per-task memory, CPU and PID limits.
- The host-side model broker accepts bounded requests only on that socket and
  uses the host's configured OpenAI-compatible provider. The provider API key
  never enters the container, task database, PWA, event stream or container
  image. Broker calls are limited by the task's model-call budget and deadline.
- Authenticated steering received during a run is bounded, scoped to that run,
  and included in subsequent model requests. Each run accepts at most eight
  messages of up to 4,000 characters. Steering does not interrupt an executing
  tool or restart the task; a waiting answer still needs a separate resume action.
- Task and event writes are transactional and append-only where they record
  human decisions. Container output and agent-controlled text are untrusted;
  public status events are schema-limited and secret-redacted.
- Every task begins as a draft. Starting or resuming requires an authenticated
  explicit action that records the selected permissions. Answers and review
  decisions never start a run. Result approval is separate from Git merge or
  publication; this service does not merge or push task branches.
- A worker loss or service restart never automatically replays a run whose tool
  outcome may be uncertain. Unexpected worker exits become failed; service
  restarts mark queued and in-flight work interrupted. Both require inspection
  and a fresh explicit start decision.

## HTTP contract

The PWA and service are same-origin. The service requires an exact configured
HTTPS origin at a trusted reverse proxy, issues Secure/HttpOnly/SameSite=Strict
session cookies after one-time device pairing, rejects cross-origin mutations,
and enables no CORS. The server binds to loopback by default. The bootstrap
pairing token is high entropy, supplied by the operator, and not stored in the
database. Device sessions are short-lived and individually revocable.

Version 1 endpoints:

- `POST /api/session/pair`, `GET /api/session`, `POST /api/session/logout`
- `GET /api/workspaces`
- `POST /api/tasks`, `GET /api/tasks`, `GET /api/tasks/{id}`
- `POST /api/tasks/{id}/start`, `POST /api/tasks/{id}/answer`,
  `POST /api/tasks/{id}/stop`, `GET /api/tasks/{id}/events?after=N`,
  `POST /api/tasks/{id}/steer`, `GET /api/tasks/{id}/diff`, and
  `POST /api/tasks/{id}/review`

Mutations require JSON, an exact Origin, bounded bodies and an idempotency key.
Task IDs are opaque and every task read or write is checked against the
authenticated self-hosted account and registered workspace. The main lifecycle
is `draft -> queued -> preparing -> running -> waiting|review|failed|interrupted`.
An answer moves `waiting` or `changes_requested` to `ready`, and a separate human
start action queues the next run. Stop requests move active work through
`stopping` to `cancelled`; queued, waiting, and ready work can be cancelled
directly. Review outcomes are `accepted`, `changes_requested`, and `rejected`.

## Configuration and operation

The separate entry point reads a private JSON configuration for data directory,
registered workspace IDs/paths and the digest-pinned, preloaded sandbox image.
Provider endpoint/model/key and the bootstrap token are supplied through the
service environment. The service does not pull images or start a model when it
starts. The operator must use an HTTPS reverse proxy or private authenticated
network, keep the data directory outside served paths and repositories, and
provide the sandbox image's Python, Git and other intentionally supported build
tools.

## Acceptance and qualification

- Twenty-six deterministic service tests cover pairing/session expiry and
  revocation, origin/CSRF checks, authorization, idempotency, task state
  transitions, event pagination, diff bounds, worker-pool concurrency, pairing
  rate limits, logout revocation, oversized request bodies, authenticated reads,
  response security headers, cross-site fetch rejection, stale-diff review
  protection, startup-failure cleanup, and no automatic start/replay. The suite
  is part of the repository Python CI gate.
- The mobile PWA workflow runs in a Chromium CI job against a mocked API; it
  checks explicit draft/start/resume/review behavior, steering, horizontal
  overflow and minimum touch-target sizes.
- A container integration check proves isolation: the task cannot reach the
  public network or another task/workspace, cannot read the host provider key,
  and can call only its bounded broker socket.
- An installed mobile browser can create a draft, explicitly start a run, close
  the PWA and laptop, reconnect to the same status, answer a question and
  explicitly resume, steer an active run for its next model step, then review
  and record a diff decision.
- Restart, cancellation, stale worker, malformed event, expired session,
  concurrent-device and secret-redaction scenarios fail closed and retain the
  audit trail.
- Production claims require an actual HTTPS deployment and container-engine
  qualification. A unit-test container stub does not establish OS isolation or
  overnight reliability.

## Current implementation boundary

The current local muxiX queue, VS Code board, and shared workspace store remain
separate. Initial remote tasks are created and controlled in this service's PWA.
Board synchronization, multi-user roles, provider-specific cloud VM adapters,
web push, merge/publish, and high availability are later integrations and are
not implied by the version-1 API.
