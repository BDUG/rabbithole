# RabbitHole shared database workspace store

Status: implementation in progress; database provider and multi-install qualification are pending.

Current implementation stores revisioned Multiplexer boards, RabbitHole session
snapshots/pages, synchronized files beneath the opened workspace, managed
scripts, and saved skills/workflows/reusable tools in separate workspace/task-
derived partitions. Runtime receipts, workflow execution status and other
transient worker files are still local-first and synchronized afterward. With shared mode enabled, the Rust worker
loads legacy session files read-only, keeps new session mutations in process
memory, and relies on action-boundary database checkpoints; it does not write
new session snapshots to the local session directory.
Migration is explicit and retains local data. Native `write_file`,
`replace_text`, `apply_edits`, single- and multi-file `apply_patch`, `delete_file`,
`restore_file`, `write_script`, `delete_script`, `skill_save`,
`workflow_save`, `tool_save`, and project-memory saves/deletes append and read
back an immutable revision before materializing the local editor/runtime
mirror. In shared mode, snapshot rollback validates all snapshot blobs first,
then commits file updates, mode changes and deletions as one bounded change set
before materializing the workspace. Script records use the stable RabbitHole session namespace; reusable
skills, workflows and tools use the runtime workspace namespace. An extension
watcher captures editor and external file changes. The database is not yet authoritative for arbitrary
process writes. The extension intercepts `run_command`, `run_script`, `nodejs`
and `python3`, runs them in a temporary workspace copy, then commits detected
regular-file changes before materializing them in the editor workspace. Their
command logs are committed through the runtime mirror. This is not an OS
sandbox: commands can target absolute paths or external resources. Shared-mode
workflows with file-writing or process steps are rejected because nested steps
cannot use the host database mediator. In shared mode, Multiplexer CLI tasks
run in a separate temporary Git worktree; changed files commit to the database
before they are pulled into the task worktree. A failed commit retains that
stage for recovery. Git metadata stays local, and the CLI remains an unsandboxed
host process. External editor writes are mirrored after a stable local
snapshot, so local bytes can exist before their database revision commits.
VS Code project memory and multiplexer follow-up suggestions are shared.
RabbitHole's completed-session suggestions are stored in the shared session
revision with a bounded three-item/2 KB-per-item schema; VS Code workspace
state is only a display cache. Migration carries local suggestions alongside
their sessions. A small
set of extension-only artifacts remains local. The worker's active lock and
transient files are excluded. Ready
multiplexer task worktrees are synchronized using a stable task-derived
workspace ID, separate from the base workspace's file namespace. Provider transaction semantics, recovery and multi-install
concurrency are not production-qualified.

The VS Code Agent Profile can set task worktree persistence to `inherit`,
`local` or `database`. `inherit` follows the workspace Shared Database setting;
`local` disables task worktree file and task runtime/session synchronization;
`database` selects the configured database and fails closed if Shared Database
is not enabled when a task uses the backend. Existing profiles default to
`inherit`. The task board's
workspace storage selection is independent. A profile stores no database URL,
workspace ID or credential. Git worktree directories, refs, index and commits
remain local. Changing the profile closes task mirrors after pending captures
finish; database revisions are retained. The explicit shared-workspace sync and
local-to-database migration actions can still synchronize task partitions
regardless of the profile's automatic backend preference.

The headless Node CLI reads the same preference from `--profile PATH` for
Multiplexer task and factory runs. It resolves database settings from its private
Shared Database configuration (`--shared-storage PATH`,
`RABBITHOLE_SHARED_STORAGE` or the default CLI directory), checkpoints built-in
task files and runtime state after actions, and synchronizes external CLI task
files and runtime state after process exit. Conflicts pause or fail the task for
review. This does not share the Multiplexer board or make task Git worktrees
portable; Python and Rust command-line hosts must provide their own adapters.

## Scope

An opt-in VS Code Extend Wizard setting selects either local storage or a shared
remote store. The intended database mode covers RabbitHole workspace source files, native
worker state, project memory and the Agent Multiplexer board and follow-up
state. The current implementation covers those records through a local mirror,
with extension-only artifacts still local and the limitations listed above.
The optional `rabbithole-db` VS Code filesystem reads source files from shared
revisions and commits VS Code editor writes before updating the local mirror.
It is available after a completed migration through **RabbitHole: Open
Database-Backed Workspace** and can be reverted with **RabbitHole: Open Local
Workspace Mirror**. Native agent tools and staged commands retain their
database-first paths. The local mirror still supports Git, language servers,
build tools and terminal processes; direct terminal or external-process writes
are captured afterward and are not database-authoritative. RabbitHole report
exports and Multiplexer JSON exports commit first when their destination is a
shared workspace file; outside destinations stay local user-selected exports.
VS Code's `onWillSaveTextDocument` event is not a suitable authority boundary:
the editor may save dirty documents without firing it during shutdown, all
listeners share a 1.5-second budget, and slow or frequently failing listeners
are disabled. It can provide best-effort early capture, but it cannot guarantee
that a database commit succeeds before every editor save. The extension declares virtual workspace support and provides a database-backed
filesystem provider. The provider fails closed on unavailable or conflicting
database reads/writes. Its current watch implementation polls shared records;
latency and scale behavior need qualification. Empty directories are local
metadata, not database records. This mode covers VS Code filesystem operations,
not OS terminal writes, direct external processes, Git metadata or absolute
paths outside the workspace; do not describe it as switching every process
write to the database.
Multiplexer task worktrees use a derived workspace partition. Native file
tools use the database-first path; multi-file patches use a read-back-verified
`workspace_change_set` marker so readers ignore prepared file revisions until
the entire set is committed. Arbitrary process writes still
reach their local staging copy before database commit. The configured CLI
executes in a separate temporary Git worktree seeded from the task worktree
and current shared file revisions. After process exit, its regular-file
changes commit as a sequence of bounded, verified change sets before the task
worktree is refreshed. If a batch, database pull or refresh fails, already
committed batches remain shared and the temporary Git worktree is retained so
remaining changes can be retried. After a detached process is confirmed stopped,
task-state inspection attempts that recovery automatically; an ended
interactive terminal stage is handled the same way. This keeps CLI file changes
out of the task worktree until their database commit, but does not sandbox the
CLI from absolute paths, external resources or Git metadata.
The profile's `local` setting skips these automatic task worktree and task
runtime/session mirrors; it does not change board persistence or remove remote
records. The `database` setting uses the existing per-task partition and does
not create a portable Git worktree. Explicit synchronization preserves local
and remote revisions and reports conflicts for review.
Selected-hunk adoption previews the resulting regular-file bytes in a detached
temporary Git worktree, commits them through the shared change-set writer, then
updates the base Git index. Task-branch merging also prepares a no-fast-forward
merge in a detached worktree, commits all added, changed and deleted regular
files as one shared change set, then moves the local base branch and index to
the prepared merge commit without rewriting its already-materialized files.
These flows order the shared file commit before their base Git index/ref update;
Git refs, index state and commit history remain local. A failed local Git step
after a successful remote commit requires local Git recovery; the remote
change-set revision is retained.

Supported adapters are Qdrant, Weaviate, OpenSearch/Elasticsearch and
SurrealDB. Qdrant, Weaviate and the search engines are document/vector indexes,
not transactional filesystems. The adapter appends deterministic immutable
revisions and detects some sibling heads. SurrealDB uses one schemafull
`workspace_record` table with a unique tenant/workspace/type/record/revision
index, typed metadata and a flexible bounded payload object. Its idempotent
schema is shared with the local Configurator service in
`profiles/surrealdb/schema.surql`. `/sql` requests carry the selected
`Surreal-NS` and `Surreal-DB` headers and the user's Bearer token; stored record
IDs are deterministic, immutable creates use `CREATE ONLY`, and reads/listing
use the tenant/workspace/type fields. Coordination-head updates and lock
deletes compare the current content hash in one conditional statement and then
read back the result. Each SurrealDB statement runs in a transaction, and
concurrent writes to the same record produce a write conflict rather than a
silent overwrite. This is a single-record guard, not a transaction over the
workspace revision graph. Since SurrealDB sorts object keys on output, this
adapter computes SurrealDB content and session-page hashes over canonical JSON;
session readers also accept the legacy insertion-order event hash. The
`parentRevision` field explicitly accepts stored `null` values. See [SurrealDB transactions](https://surrealdb.com/docs/learn/querying/concepts-and-guides/transactions),
[UPDATE](https://surrealdb.com/docs/reference/query-language/statements/update),
and the [HTTP protocol](https://surrealdb.com/docs/reference/protocols/http-protocol).
The Multiplexer UI and shared CLI board mutation paths now append an immutable
revision and conditionally advance one coordination head on Qdrant, SurrealDB,
OpenSearch and Elasticsearch. The head names the authoritative board revision;
an unsuccessful or ambiguous compare-and-set leaves the appended revision
unreferenced and is not retried. Weaviate continues to use the legacy append and
graph-conflict path. The coordination head now also supports shared factory
run transitions, task reservations, bounded artifact chunks, completed-run
registry updates, and head-reachable run listing and inspection on the
CAS-capable adapters. Workspace-file, session and follow-up writes do not
participate in the head. The local factory stages are not wired to the shared
run APIs, and task/candidate Git bundles are not yet generated, validated or
rehydrated. Provider replication visibility and independent multi-install
behavior are not qualified, so a strict cross-install guarantee is not
established. Clients must fail closed instead of silently using last-write-wins.

Provider APIs expose different concurrency controls: Qdrant supports conditional
point updates, OpenSearch and Elasticsearch support sequence-number conditional
document writes, SurrealDB uses content-hash-filtered single-record statements,
while this Weaviate REST adapter uses create-only immutable objects. Qdrant documents version-matched conditional updates for optimistic
concurrency and requires `update_only` to prevent a missing point from being
inserted by a conditional update ([Qdrant point updates](https://qdrant.tech/documentation/manage-data/points/)); its `ordering=strong` option serializes writes through the permanent leader ([Qdrant consistency](https://qdrant.tech/documentation/scaling/consistency-guarantees/)). OpenSearch and Elasticsearch compare `_seq_no` and `_primary_term` on conditional document writes ([OpenSearch update API](https://docs.opensearch.org/latest/api-reference/document-apis/update-document/), [Elasticsearch optimistic concurrency](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/optimistic-concurrency-control)). These are single-record controls, not interchangeable workspace transactions. Weaviate documents eventual consistency for distributed objects and no transaction or serializability guarantee ([Weaviate consistency](https://docs.weaviate.io/weaviate/concepts/replication-architecture/consistency), [Weaviate FAQ](https://docs.weaviate.io/weaviate/more-resources/faq#q-what-is-weaviates-consistency-model-in-a-distributed-setup)).

A lock document alone cannot fence a paused client from writing a different
immutable record after its lease expires. The board CAS currently fences
Multiplexer board reads and writes, including UI edits, shared CLI migration,
publish and conflict resolution, on Qdrant, SurrealDB, OpenSearch and
Elasticsearch. Shared
factory transition and reservation primitives also advance this head, but the
local stage runner does not call them. Workspace-file/editor-sync and other
record paths remain outside the head. Weaviate retains the legacy append and
graph-conflict behavior. Provider visibility delays and mixed old/new clients
can still defer detection; independent multi-install qualification remains
open. Shared factory execution therefore remains disabled until the runner
uses the head for every transition and portable task/candidate artifacts are
generated, verified and rehydrated with the provider behavior qualified.

## Shared software-factory run protocol (design; partially implemented)

Factory execution needs a provider-owned mutable
`workspace_coordination_head` in addition to immutable board revisions, run
manifests, transitions and Git artifacts. One head is the sole authority for
both the shared Multiplexer board and its active factory run. It contains the
current board revision hash, completed-run registry root, a
workspace-monotonic fencing number, and either no active run or the active run
ID, owner actor ID, lease expiry, pinned task IDs, active-run fence, manifest
hash, current transition hash, cumulative artifact bytes, cumulative uncompressed
Git bundle bytes, cumulative Git bundle object count and publication phase. Publication phases are
`none`, `push_pending`, `push_uncertain`,
`push_verified`, `pr_create_pending`, `pr_create_uncertain` and `published`.
The registry is limited to 10,000 completed/abandoned runs per workspace;
reaching the limit blocks a new authorization until an explicit archive
operation is designed and qualified. A
create-only insert establishes the initial head from the resolved current
board. Only one factory run may hold the workspace lease at a time; it reserves
all of its task IDs in the same head update so different run IDs cannot claim
the same task set.

Factory lease duration is 60 seconds with renewal every 20 seconds. Expiry is
only takeover eligibility; every acquisition, renewal and state write still
uses the provider CAS. Clock skew may delay or accelerate a takeover attempt,
but it cannot authorize a write without winning that CAS.

The provider interface is `createCoordinationHead(initial)`,
`readCoordinationHead()` and
`compareAndSwapCoordinationHead(expectedRead, nextHead)`. `expectedRead` is the
whole validated result from `readCoordinationHead`, including the head,
workspace identity and provider OCC token. Create uses insert-only/create-only
semantics. The CAS requires `nextHead.parentRevision` to equal the observed
head content hash, permits the workspace fence to stay unchanged or advance by
exactly one, rejects a different run replacing an active run, and requires a
new immutable transition receipt whenever status, publication state, owner,
lease expiry or any cumulative artifact or bundle accounting field changes.
Releasing a run
requires a verified registry entry chained from the current root and rejects
pending or uncertain publication phases. The provider write is sent once without retry.
A definitive provider precondition failure returns `conflict`; a transport
ambiguity, a missing read-back or a head already advanced past the proposed
hash returns `uncertain`. Exact read-back of the proposed content hash is the
only direct `committed` result. A higher-level reconciler may prove success by
validating the descendant transition chain; otherwise it preserves the
uncertain state. Weaviate returns unsupported. No immutable append API may be
used to emulate this mutable head.

Every new shared-board writer and every factory state change first appends its
immutable board revision and, for a factory transition, its canonical
transition receipt. It then conditionally advances this one head from the
exact provider revision it read, updating the board pointer and factory
transition pointer together. Finalizing or explicitly abandoning a run also
appends a `factory_run_registry` record and advances the registry root while
releasing the active task reservation. The registry is an immutable hash
chain rooted in the head so completed runs remain listable and inspectable
from another installation. A board update touching a task reserved by an
active factory run is rejected unless it presents that run ID and current
fence. Lease expiry makes takeover eligible; the successful head replacement
increments the fence and revokes the prior owner's authority. Wall-clock time
alone never grants write authority. Readers trust only board revisions and
transition chains reachable from the head. Records whose head advance lost a
race remain orphaned and are ignored. A failed or ambiguous write is
reconciled by reading the head: a transition succeeded only if the head names
its exact revision and fence. Writers do not blindly retry an ambiguous
transition or replay it under a new fence. A stale owner may continue local
work, but cannot create an authoritative board or run transition after
another owner advances the fence. Clients without coordination-head support
may leave unreferenced legacy revisions; new clients retain and surface these
records but never adopt them implicitly.

OpenSearch and Elasticsearch implement head replacement with the `_seq_no` and
`_primary_term` returned by the direct document read. Qdrant requires version
1.17 or newer and must use `PUT /collections/{collection}/points` with
`wait=true`, the `update_filter` body field, `update_mode=update_only`, and
`ordering=strong`. That filter must match tenant, workspace, record type,
record ID and the observed `contentHash`; because that hash covers the full
head payload, it also commits to the observed fence. The point payload and its
new content hash/fencing number are then read back; an acknowledged operation
without an exact match is not success. Weaviate does not meet this
compare-and-set contract and must reject shared factory execution. Any provider
conflict, missing concurrency metadata, unsupported version, timeout with an
unresolved head, or read-back mismatch fails closed.

Shared JSON alone does not make a run portable: task worktrees and candidate
commits currently exist only in local Git repositories. The new
`software-factory-artifacts.cjs` helper creates and verifies bounded,
content-addressed Git bundles, then imports verified objects into an isolated
`refs/rabbithole/factory-shared/<runId>/` namespace without checking them out.
It requires one exact advertised ref and commit, explicit prerequisite commit
IDs, the active fence, and a descriptor that includes byte length, chunk count,
object format and SHA-256. Before invoking Git's pack indexer, a bounded zlib
preflight checks the pack header, object count, declared entry sizes, and delta
target sizes; its output limit prevents oversized entries from being expanded
by the indexer. Then `git bundle verify` and `git bundle list-heads` check the
bundle and prerequisites, and a temporary bare repository plus `git index-pack`
and `git verify-pack` independently measures and cross-checks its object count
and uncompressed object bytes.
The host Git wrapper disables system/global configuration and credential
helpers, installs an empty hooks directory, and rejects repository-local
executable Git configuration. Bundle imports remain data-only: no file is
checked out, and a worktree can be recreated only from the verified commit.
Limits are 64 MiB per artifact, 512 MiB cumulative artifact bytes,
512 MiB cumulative uncompressed object bytes and 100,000 cumulative objects.
Exceeding any limit blocks the transition before the head advances. Local
paths, credentials and provider secrets are excluded. The shared factory stage
runner does not yet call this helper or the shared run APIs; its generation,
verification and import paths still need connected-stage qualification. If an
artifact is missing or corrupt, the run remains inspectable but cannot resume
or publish.

The single workspace head avoids a race between separate run-head, task-claim
and board-head records. If a board projection is not yet materialized after an
authoritative factory transition, the next holder rebuilds it from the
transition chain before allowing another mutation or publication. All new
board mutation paths, including editor sync, CLI, imports, resolution and MCP,
must advance the same head; protecting only factory CLI calls is insufficient.

Provider fencing cannot revoke a paused process's already-held Git or GitHub
credentials. Shared publication therefore records separate one-shot effect
states in the authoritative head. First it binds a push attempt to the exact
candidate SHA, repository, run branch, expected prior branch SHA and attempt
ID. The push uses an exact lease on that branch/ref and may be issued once; an
uncertain push is reconciled by read-only inspection. After the branch is
verified at the pinned SHA, a current-fence transition records a one-shot
draft-PR create attempt with the exact repository, base, head, body hash and
attempt ID before the POST is sent. The create call is never retried. A paused
original process may finish only the already-recorded one-shot effect, even
after lease expiry; another installation may inspect or reconcile but may not
issue it. Starting a new push or create after an uncertain result requires
out-of-band proof that the original publisher has stopped and its one-shot
call cannot still be issued. When that cannot be established, the run remains
uncertain for manual recovery. A human click alone does not revoke stale
credentials.

Enablement requires two independent installations using separate store clients
against each supported provider. Qualification must cover simultaneous
acquisition, lease expiry and takeover, a stale writer resuming after takeover,
two run IDs claiming overlapping tasks, concurrent ordinary board edits,
lost responses before and after a successful head CAS, orphan revision/receipt
visibility, incomplete/corrupt bundle rejection and Git artifact rehydration,
and stale publishers at each `push_pending` and `pr_create_pending` phase. It
must prove that only the
current head fence can advance authoritative board/run state, that only the
recorded single-use attempt can publish while uncertain, and that recovery
never repeats either external write without proof that the original caller
stopped. It also must prove that a not-found PR reconciliation after a
completed push cannot advance directly to a second create attempt.
Until that evidence exists, shared-board execution and publication gates stay
closed.

## Logical schema target

`schemaVersion` is per record. Existing v1 and v2 records remain readable. A v2
workspace manifest is an additive record at `recordId=workspaceId` and
`revision="manifest-v2"`; it declares the coordination and factory record
families without rewriting or deleting the existing `manifest-v1`. A v3
manifest adds `multiplexer_evaluations` without rewriting either older
manifest. Evaluation records use schema version 3. Clients that do not
understand a newer record family must preserve it and must not claim their
manifest describes it.

Every record has `schemaVersion`, `tenantId`, `workspaceId`, `recordType`,
`recordId`, `revision`, `parentRevision`, `createdAt`, `updatedAt`, `actorId`,
`contentHash`, and `payload`. Tenant/workspace/actor IDs are opaque stable IDs,
not filesystem paths. All queries filter on exact tenant and workspace IDs.
Unknown schema versions, malformed records, hash mismatches and cross-tenant
results are rejected.
Tenant/workspace filters are application-level partitioning, not authorization.
Weaviate also scopes requests to its native database tenant, but Qdrant payload
filters and OpenSearch/Elasticsearch query filters do not prevent a credential
with collection/index access from querying another partition. Operators must
configure provider-side credential and collection/index permissions for their
security boundary; the adapter does not provision per-team database users or
ACLs.
The current adapter also binds deterministic record IDs to their payloads:
file IDs to canonical paths, chunk IDs to file revision and ordinal, session
page IDs to session snapshot and ordinal, and singleton board/migration IDs
to their declared record family. These checks run on append and every provider
read, before a record is consumed by a sync layer.

The production target includes these record families:

- `workspace_manifest`: immutable v1 binding of tenant/workspace identity,
  schema version and enabled record families, retained for compatibility. An
  additive v2 manifest lists the new v2 record families. Mutable sequence,
  migration progress and current root revision remain in revisioned records
  rather than this create-once identity record.
- `workspace_file`: normalized relative path, MIME/encoding, regular permission
  bits, byte length, SHA-256, chunk descriptors and ACL metadata. File bytes are UTF-8 or binary
  chunks stored as payload documents; vectors are optional retrieval metadata
  and never replace authoritative bytes.
- `workspace_revision`: immutable file chunk with parent file hash, ordinal,
  chunk count, encoded bytes and verified length.
- `workspace_change_set`: a bounded immutable manifest that makes a prepared
  group of file revisions visible together after its full revision and chunk
  set has been read back and verified.
- `agent_session`: session metadata and bounded event-page references. A new
  snapshot can reuse immutable pages from its parent and append only new events;
  each page reference records the snapshot revision that created it.
- `multiplexer_followups`: bounded suggestions keyed by stable task and session IDs, with goal hashes and update times.
- `multiplexer_board`: revisioned task records and board layout, with stable
  task IDs and links to session IDs and workspace revisions.
- `multiplexer_evaluations` (v3): one revisioned suite and run-history snapshot
  per workspace, bounded by the evaluation store validator. Updates point to
  the preceding revision; competing heads remain visible and block stale
  writes. Evaluation definitions never contain credentials or task transcripts.
- `workspace_coordination_head` (v2): one mutable CAS document per tenant and
  workspace, with `recordId="coordination-head"` and stable
  `revision="head-v1"`. It points to the authoritative `multiplexer_board`
  revision and completed-run registry root, and holds the workspace fencing
  number plus the single active factory run, its claimed task IDs, owner,
  active-run fence, lease expiry, manifest hash, transition hash, publication
  phase and cumulative raw artifact byte total. Its provider revision or content hash is the expected
  value for every CAS. There is no second mutable run or task lease head for
  this board.
- `factory_run_transition` (v2): immutable receipt with `recordId=runId`,
  `revision=SHA-256(canonical transition payload)`, and `parentRevision` equal
  to the preceding transition hash. Each receipt binds its fence, actor,
  manifest hash, transition type, target run status, publication phase and
  attempt ID, artifact hashes and cumulative raw artifact byte total.
- `factory_run_registry` (v2): immutable completed/abandoned run index entry
  with `recordId="factory-runs"`, `revision=SHA-256(canonical registry
  payload)`, and `parentRevision` equal to the prior registry entry hash. Each
  entry binds run ID, terminal manifest/transition hashes, terminal status and
  completion time. The coordination head's registry root is authoritative;
  run discovery follows this chain and verifies each entry before offering
  inspection. The workspace limit is 10,000 entries.
- `factory_run_artifact_chunk` (v2): immutable content-addressed chunks for
  manifest snapshots and Git bundles. `recordId` is the hash of run ID,
  artifact SHA-256 and chunk index; `revision` is the artifact SHA-256 plus
  chunk index. The payload binds artifact kind, run/task/transition identity,
  chunk index/count, total byte length and canonical base64 bytes. Manifests
  and bundles share this format and are bounded by per-artifact and per-run
  limits. The current adapter enforces a 64 MiB per-artifact bound and a 512
  MiB cumulative raw-transfer bound per active run; compressed and
  uncompressed Git pack size and object-count checks remain required before
  shared execution.
- `actor_lease`: remains a possible generic actor coordination record for
  future operations. It is not authoritative for Multiplexer board or factory
  execution and must never be combined with a second head for the same board.

Large files and event histories are chunked below provider request limits.
Chunks include the parent record ID, ordinal, count, byte length and digest;
incomplete sets are not visible as committed revisions. Secrets, API keys,
provider credentials and local machine paths are excluded from shared records.
Provider credentials stay in VS Code SecretStorage under keys scoped to the
database provider and endpoint origin; changing the endpoint cannot silently
reuse a different database's credential.
Regular permission bits (including executable bits) are part of each file
revision and are restored on workspace mirrors; legacy records without a mode
are interpreted as private files with mode `0600`.

## Provider mapping

Each provider has a versioned mapping document and explicit index/collection
setup. Qdrant uses UUID point IDs, payload filters for tenant/workspace/type,
and payload-only authoritative data unless vectors are explicitly configured.
Setup requires Qdrant 1.17 or newer because immutable revision insertion uses
the `insert_only` upsert mode. Concurrent first-time setup is idempotent: a
client that loses collection/index/class creation re-reads and verifies the
resulting schema before enabling writes. Point writes use `ordering=strong` and
wait for completion; point scrolls request `consistency=all`, so a workspace
read checks every replica rather than relying on one Qdrant peer. See the
[Qdrant consistency controls](https://qdrant.tech/documentation/scaling/consistency-guarantees/)
for the provider semantics and replica availability tradeoffs.
Weaviate uses a versioned collection with typed metadata, native multi-tenancy,
and one deterministic database tenant per tenant/workspace pair. Every create,
read and list is scoped by that native tenant, so the adapter never scans other
workspaces' records and filters them locally. Weaviate 1.20 or newer is required
for native multi-tenant collections (REST consistency controls are available
from 1.18), and object creates, reads, deletes and collection
listing request `consistency_level=ALL`. Existing non-multi-tenant classes
must be migrated to a new collection because Weaviate makes this setting
immutable. Tenant/workspace/type/record identity and `contentHash` fields are
filter-indexed; opaque payload JSON is not searchable or filter-indexed. On an
existing multi-tenant class, `contentHash` must have a ready filterable index
before this adapter accepts writes. If the index is absent, an operator must
complete and verify a supported Weaviate reindex or migrate records into a new
versioned class; setup does not launch a potentially long server-side reindex.
See [Weaviate's
replication consistency model](https://docs.weaviate.io/weaviate/concepts/replication-architecture/consistency)
for its tunable read/write guarantees. OpenSearch/Elasticsearch use
versioned indices, strict mappings, keyword identity fields, bounded payloads,
and create-only immutable document IDs. Their writes wait for
`refresh=wait_for` before search-based read-back and sibling checks, adding
refresh latency to each immutable record. The OpenSearch and Elasticsearch
adapters also implement conditional replacement of the coordination-head
document. Provider setup validates TLS, authentication,
limits and capabilities before enabling writes. HTTPS is required except an
explicit loopback development endpoint. Redirects, URL credentials, arbitrary
headers, cloud metadata destinations and cross-origin credential forwarding
are rejected.

These provider operations must not be confused with a transaction over the
workspace revision graph. Qdrant `insert_only` protects one point ID, and
OpenSearch/Elasticsearch `_create` protects one document ID. Board CAS makes
the coordination head authoritative for board writes on those adapters, but
serializes only that one record; it does not make other workspace record paths
transactional or ensure that every install immediately observes all siblings.
Weaviate creates one object per immutable revision and scopes it to a native
tenant, but its documented distributed consistency is eventual and it does not
offer transactions or serializability. No provider is currently qualified for
production-grade multi-writer serialization. Shared factory execution is not
enabled by board CAS alone.

`RemoteWorkspaceStore` exposes `health`, `ensureSchema`,
`ensureWorkspaceManifest`, `verifySchema`, `append`, `get`, `list`,
`supportsCoordinationHeadCas`, `readCoordinationHead`,
`createCoordinationHead`, `readCoordinationBoard`, `commitBoardRevision`,
`compareAndSwapCoordinationHead`, `writeFactoryArtifact`,
`readFactoryArtifact`, `advanceFactoryRun`, `releaseFactoryRun`,
`listFactoryRuns`, `inspectFactoryRun`, `remove`, `acquireMigrationLock` and
`releaseMigrationLock`. Workspace-file, session and higher-level board APIs
live in their respective adapters. Factory registry
traversal follows the head's registry root and verifies its hash chain;
`inspectFactoryRun` verifies the selected run's full transition chain.
Artifact helpers upload and read bounded chunks with exact read-back,
consistent metadata, byte-length and SHA-256 checks. Uploaded chunks remain
unreferenced until a transition receipt and coordination-head update name
them; consuming an artifact also requires its hash to appear in the verified
head-reachable transition chain. The coordinator primitives reserve task IDs
in the head and advance a run transition through one CAS. The shared CLI
exposes read-only `shared factory list` and `shared factory inspect RUN_ID`
operations. The bounded Git bundle helper can create, verify and import
repository objects. The factory stage runner does not yet call the coordination
or artifact APIs to generate, persist, verify or rehydrate task/candidate
bundles. It still stores its manifest and worktree state locally and cannot
rehydrate a run from head-reachable remote artifacts.
Shared execution and cross-install resume remain disabled until the stage
runner persists every transition, transfers and verifies its artifacts, and
passes two-install and provider-specific qualification.

Factory manifests, transitions, registry entries and artifact chunks use the
immutable-record `append`/`get`/`list` operations and their schema-validated
IDs. Repeating an append with the same record identity and `contentHash` is
idempotent; the same identity with different content is a hard conflict. Reads
address exact record type/ID/revision and verify the full content hash. Run
listing follows the coordination head's registry root and ignores unreferenced
records; it does not infer authority by scanning for the latest timestamp.
Calls have bounded time,
request and response sizes. Reads and immutable writes retry a small bounded
number of times after timeouts, connection resets, rate limiting, and transient
gateway or service errors; mutable CAS operations and non-idempotent operations
are not retried. A successful HTTP response is not enough: committed revision
hashes and the workspace head must be read back and verified. If another valid
writer advances the head before exact read-back, the current adapter reports
`uncertain` even if a later board revision may descend from the attempted one;
the caller must stop and inspect/reconcile rather than retry automatically.

## Extend Wizard and configuration

The VS Code Extend Wizard offers `Local` and `Shared database` storage modes.
After migration, it can open an optional `rabbithole-db` workspace filesystem
that makes VS Code editor reads/writes database-backed before local mirror
materialization. Database mode remains unqualified for concurrent multi-install
writer fencing, and terminal or external process writes remain local-first.
Database setup selects provider, endpoint, tenant/workspace identity, index or
collection and SecretStorage credential. SurrealDB setup also selects a
namespace and database and uses the schema-owned `workspace_record` table. A
capability check shows the target
and enabled data classes before applying configuration. Settings never contain
the API key. Configuration changes do not migrate or delete data implicitly.
An explicit command can update provider settings later.
After a successful connection, the Extend Wizard offers **Migrate local work
now** or **Migrate later**. Choosing the first option enters the same local
inventory preview and explicit migration confirmation used by the standalone
migration command; configuration alone never begins a data copy. Local source
data remains available after migration, and an interrupted migration can be
reviewed and explicitly resumed.
Tenant/workspace IDs partition adapter reads and writes but do not grant
authorization. Provider-side permissions must restrict each credential to its
intended collection/index and tenant boundary. Configurator-created SurrealDB
users use the database `EDITOR` role, so each token can edit all logical tenant
and workspace records in that selected database. Use separate databases when
collaborators need separate access boundaries. Per-user tokens last 30 days and
are renewed by signing in again with the same username and password.

The wizard explains that source files remain materialized in the opened
workspace for VS Code, Git and build tools. It shows sync state, current remote
revision, pending local changes and unresolved conflicts. Offline edits remain
local pending work and cannot be described as shared until committed.
File-sync checkpoints are scoped to the canonical local root, partition ID,
provider, endpoint, collection, tenant ID and workspace ID, so a checkout
repointed at another database cannot reuse revision bases from the previous
target. The wizard closes old sync handles without pulling during
reconfiguration, retains the local checkout, and enables shared mode only
after the new target's initial pull succeeds; differences remain visible as
conflicts.

## Migration

Migration is an explicit operation with preview, confirmation, copy,
read-back verification and a durable journal. It enumerates regular files
beneath the workspace and ready task worktrees, RabbitHole session/runtime
state, project memory, the multiplexer board and follow-up suggestions. It
also includes reusable Multiplexer browser flows in their own derived
workspace namespace; flow save/delete and archive replacement are database-first.
It excludes `.git`, active locks and temporary files; other regular workspace
files, including untracked files and `.env`, are included in the preview.
Before copying, it records a fingerprint of each partition and the combined
source snapshot. Each partition records pending/running/complete/failed state
and a bounded result summary. Resume re-runs idempotent reconciliation for all
partitions, including completed ones, so a status mark never substitutes for
checking the source against current remote records.
File partitions commit bounded groups of at most 1000 files and 512 MiB through
a read-back-verified `workspace_change_set`; completed groups remain valid if a
later group fails, and rerunning the same fingerprint skips already matching
files. After all copies, source fingerprints are checked again; drift leaves
the journal failed so the changed sources can be reviewed and migrated again.
Rerunning a failed migration uses idempotent imports and retains all local
files. A completed journal is historical evidence only; a later migration
with the same source fingerprint starts a new reconciliation and rechecks every
partition against current remote records before enabling shared mode. The
journal is stored as immutable revisions in the shared
database. Before final fingerprint verification, migration drains pending
filesystem watcher captures and scans its mirrored partitions for local
changes made during the copy. Watchers remain active after completion for
subsequent local-first editor changes. Resuming a journal marked running requires explicit confirmation
that no other install is still migrating; a create-only lock prevents a second
install from acquiring the same active migration, but does not provide a lease
or fencing token. Migration does not create an independent backup, delete
local files or implement a transactional database cutover. Shared mode is
enabled only after all partitions and the final source fingerprint verify; a
failed local-only migration leaves local mode enabled and retains completed
database batches for confirmed resume.

The VS Code command `RabbitHole: Sync Shared Workspace Now` drains queued file
watcher captures and then explicitly reconciles changed local files and remote
revisions for the opened workspace, RabbitHole runtime, project-memory file,
saved browser flows and ready task worktrees. It reports unresolved file
conflicts, attempts independent partitions even when one fails, and commits
file changes in bounded batches. This is a recovery and operator-triggered sync
action; it does not change the local-first behavior of terminal/external process
writes or add a cross-install fencing primitive.
In shared mode, an absent remote Multiplexer board is an empty shared board;
the client never silently substitutes its private local board. Explicit
migration is the only path that imports that private board into shared storage.
Shared follow-up suggestions follow the same rule: an absent remote record does
not expose per-install suggestions, and migration snapshots the local follow-up
store before remote state is loaded.

## Collaboration and recovery invariants

- The database is the source of truth only after verified cutover.
- Every file/session/board update uses an expected revision and actor identity.
- Concurrent writes preserve both revisions and produce a visible conflict;
  no client silently overwrites another install.
- Multiplexer task records carry a per-VS-Code-host run-owner ID while a task is
  running. Opening the shared board only auto-recovers a running attempt owned
  by the current host session when that host has no active task controllers;
  foreign, previous-session or legacy ownerless runs remain running until a
  human verifies the owner stopped and explicitly marks the task interrupted.
- Session event sequence numbers are unique within a session; page hashes
  detect missing, duplicate or reordered events.
- A board task update cannot change another task without its revision check.
- Interrupted migration, sync or provider outage preserves the last verified
  local mirror and an inspectable retry state.
- Export/backup is provider-independent and includes schema version, hashes,
  and a manifest; restore validates fully before cutover.
- Database mode cannot claim all writes are remote while any agent tool,
  terminal process, script, browser action, editor extension or multiplexer
  subsystem can modify source files without the sync mediator.

## Implemented v1 record schema

The adapter accepts `workspace_manifest`, `workspace_file`, `workspace_revision`,
`workspace_change_set`,
`agent_session`, `session_page`, `multiplexer_board`,
`multiplexer_followups`, `migration_journal` and `migration_lock`. It validates
the common tenant/workspace envelope,
content hash, timestamps and per-type payload keys, types, identifiers and
bounds on both append and read. Before a mirror starts syncing, each install
creates or verifies the immutable `manifest-v1` workspace identity record,
binding the tenant, workspace ID, provider, collection/index, schema version
and enabled record families. A mismatch fails closed before workspace writes
begin. A versioned local schema manifest drives
provider mapping setup; setup verifies required Qdrant keyword payload indexes
for tenant/workspace/type/revision lookup and conditional content-hash deletion,
Weaviate property types, vectorizer and index flags, or strict search-index field
types before enabling writes. Unknown record types and fields fail closed. The
v3-only `multiplexer_evaluations` record uses the same bounded suite and run
schema as local evaluation storage.
The v1 `multiplexer_board` record stores a bounded task array rather than
independent task records. When board branches conflict, the resolver can merge
changes to different task IDs from their uniquely nearest common ancestor;
overlapping changes to the same task remain a manual revision choice.
Follow-up conflict resolution applies the same common-ancestor merge to
different task IDs, while competing suggestions for one task remain a manual
revision choice.
Migration start acquires a deterministic create-only `migration_lock` record.
Journal reads reject a complete migration with unfinished partitions, a failed
migration with a running partition, and result summaries attached to any
non-complete partition.
Only its owner may release it after recording completion or failure. A crashed
install leaves the lock in place; resuming requires explicit confirmation that
the previous process is no longer active. If the journal is failed but the lock
remains, the same run can be explicitly resumed for the unchanged source
fingerprint while preserving completed partitions. A completed journal may
release only its matching stale lock; unrelated lock/journal pairs fail closed.
Lock removal is compare-and-delete on Qdrant (payload-filtered deletion),
Weaviate (tenant-scoped batch deletion filtered on exact identity and
`contentHash`), and OpenSearch/Elasticsearch (sequence-number conditional
deletion). Weaviate schema verification requires a ready filterable
`contentHash` property before any writes, so older classes without that index
fail setup closed until an operator performs and verifies the schema migration.
Project memory is stored as an aliased `workspace_file`; it does not use a
`project_memory` record type. `workspace_revision` stores base64 file chunks.
Session pages have ordered page indexes, event counts, and SHA-256 hashes of
their canonical event arrays; each session manifest repeats the page hashes so
the reader checks both page content and its reference. This detects page
substitution and corruption, while the immutable revision graph preserves
older snapshots. Existing v1 pages created before page hashes were introduced
remain readable and may be referenced by later snapshots; every newly written
page includes a hash. Board, follow-up, and session revisions support explicit branch
resolution. The migration journal stores source fingerprints and per-partition
progress; its create-only migration lock has no lease or fencing token. Actor
leases are not implemented.

## Current implementation limits

The current v1 adapter maps all data classes to a provider collection/index or
SurrealDB table and
uses append-only records, bounded payloads and content-hash read-back. It does
not yet enforce the full logical schema above: actor leases and backup/restore
are absent. A
`workspace_change_set` marker gives compliant readers a logical visibility
boundary for multi-file agent patches; providers still do not supply atomic
multi-record writes or cross-install compare-and-set. The migration journal is immutable progress tracking, not a
lease/fencing protocol or atomic cutover. Qdrant/Weaviate/OpenSearch/Elasticsearch/SurrealDB
behavior has not been qualified against supported server versions.
The 30-second background pull, plus per-inference/action refresh, and record
pagination need large-workspace load measurements. Visible conflicts pause the
agent, but refresh does not provide an atomic lease or fencing token. Treat this
as an implementation preview, not production-grade shared storage.

In the VS Code preview, native `write_file`, `replace_text`, `apply_edits`,
`delete_file`, and single-file `apply_patch` actions use a database-first host
path: immutable chunks and the file revision are written and read back before
the local editor mirror is replaced. Multi-file `apply_patch` writes all
immutable chunks and file revisions first, then appends and reads back one
`workspace_change_set` manifest before materializing any affected local file.
Readers ignore file revisions whose manifest is absent or does not reference
that exact path and revision. A detected sibling
revision stops local materialization and keeps both database revisions for
resolution. RabbitHole checkpoints each session before model work and after
completed tool actions; a failed checkpoint pauses the run before another
action. Append-only snapshots reuse committed event pages. Managed
script/skill/workflow/tool writes use the same database-first commit
path. Workspace-skill and visual-workflow editor save/delete actions also use
that path in shared mode. Workspace and runtime mirrors refresh before model
requests and action execution; visible conflicts pause the run. This narrows
stale-read windows without providing atomic coordination. One-shot `run_command`,
`run_script`, `nodejs` and `python3` actions run in a temporary workspace copy;
detected regular-file changes commit before the local mirror is updated, and
command logs use the runtime mirror. This is not an OS sandbox, so commands can
still bypass staging through absolute paths or external resources. Interactive
child-process tools, reusable-tool execution, the agent `package_results` tool
and project-knowledge tools are not advertised or dispatched in shared mode
because their native paths write outside the shared database mediator. The
user-facing result ZIP export stores its runtime artifact in shared storage
before exporting it, and uses a database-first commit if its chosen destination
is inside the workspace. When the ordinary `file` workspace is open, editor writes still reach the
local mirror before watcher synchronization. The optional `rabbithole-db`
filesystem instead commits and verifies editor writes before mirror updates. In shared mode, workflow status is retained in
the database-checkpointed session; workflows with file-writing or process steps
are rejected because nested native execution cannot use the host database
mediator. External editor watcher events coalesce for 120 ms; changed files are captured with
two matching snapshots 50 ms apart, then committed as sequential bounded
change sets (at most 1000 files and 512 MiB each). If a later batch fails,
earlier committed batches remain shared and local bytes remain available for
retry. Background capture visibly skips individual files over the 64 MiB
limit; explicit migration preview still fails on such a file so the source
scope is not understated. CLI task
worktrees pull before launch and watch for changes while the process runs; a
failed watcher commit aborts the process and final sync prevents the task from
being reported complete. Local bytes can still exist after the
process wrote them, so these paths do not yet satisfy a strict
database-authoritative write path.

## Acceptance and evidence

Required before production claims: provider contract tests for all adapters;
two-install concurrent edit and fencing tests; offline/reconnect tests; chunk
boundary and corruption tests; migration resume and rollback tests; workspace
mirror drift detection; worker tool and terminal mediation; session/board
revision races; backup/restore; credential redaction; installed VS Code wizard,
editor and task-board flows; and load/latency measurements against stated
limits. Update the status report only with observed command results. Until these
checks pass, remote workspace storage is not production-qualified.
