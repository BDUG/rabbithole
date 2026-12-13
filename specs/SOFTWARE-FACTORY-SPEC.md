# Spec-to-PR Software Factory Specification

## Purpose

Define a governed workflow that turns a human-authored project specification
and repository policy into a reviewable draft pull request. The human owns the
desired behavior and repository guardrails, approves the bounded run, and makes
the final pull request and merge decisions. Agents prepare and verify a
candidate; they do not merge it.

## Scope

The first host is RabbitHole's VS Code Agent Multiplexer and its headless CLI.
The factory reuses the Multiplexer's task graph, task worktrees, task run
receipts, final review gate, and existing provider routes. A factory run owns
one approved specification, one immutable policy snapshot, one base commit, a
bounded set of tasks, and one integrated candidate branch. Completed task
branches are integrated in dependency order into that candidate before the
factory-level checks and pull request are prepared.

The first pull request provider is GitHub through the locally authenticated
`gh` CLI. Authentication is never stored in the Multiplexer board, factory
manifest, prompts, or logs. Creating a draft pull request is an explicit,
reviewed external action. Draft PR publication does not approve, mark ready, or
merge the pull request.

## Roles

| Stage | Accountable role | May do | Handoff |
| --- | --- | --- | --- |
| Specification | Human specification owner | Define outcomes, requirements, and acceptance criteria | Versioned Markdown specification |
| Policy | Human repository maintainer | Set enforced paths, checks, permissions, and budgets | Versioned JSON policy |
| Triage and planning | Spec Analyst / Planner | Read pinned specification and bounded repository facts; propose a rationale-bearing requirement map and task DAG | Reviewable plan with requirement coverage and unresolved items |
| Run authorization | Human operator | Approve the exact spec, policy, task graph, base commit, and bounded permissions | Authorized factory run |
| Implementation | Assigned task agents | Edit only their prepared task worktrees under host permissions | Per-task candidate commits and run receipts |
| Verification | Host and Tester | Run policy-required checks against task and integrated candidates | Commit-bound check receipts |
| Review | Independent reviewer and human result reviewer | Inspect the current integrated diff, requirement map, and receipts | Review findings and explicit acceptance |
| PR publication | Human operator via host action | Confirm branch push and creation of a draft PR | Provider URL, number, and published head SHA |

Persona and skill text guides model behavior. It does not grant filesystem,
command, network, approval, or GitHub permissions.

## Repository policy

The repository policy is source-controlled JSON with format
`rabbithole/software-factory-policy/v1`. The selected policy file is pinned by
content hash for a run. It defines:

- the allowed PR base branch;
- task count, run-time, and model-call limits;
- task edit/command permission ceilings;
- per-task native tool selections, limited to policy `permissions.nativeTools`;
- command executables, limited to policy `permissions.executables` and the
  invocation's exact `--allow-command` values captured at authorization;
- required verification commands as literal argument arrays;
- denied path patterns and any required path ownership rules;
- whether a final independent review is required;
- the GitHub repository identity when it cannot be derived safely from `origin`.

The host validates the policy before creating a plan or starting a run. Agents
cannot edit the active policy snapshot, relax it, or select a different policy
during a run. A task with no explicit tool selection receives the policy's full
native tool allowlist. Command tools remain disabled unless the task also has
command permission and at least one executable survives the intersection of
policy and invocation allowlists. The host records that effective executable
list in the run manifest and displays it during authorization. Later task
attempts intersect the saved list with the current invocation allowlist, which
may narrow but cannot expand the authorization. A command-enabled legacy run
without a saved list fails closed and needs a fresh authorization. Policy prose
that is not represented by a host-enforced field is advisory and must be
identified as such.

On Linux, command-enabled built-in tasks in prepared worktrees and every policy
verification check run under Bubblewrap. The command process can write only to
its task worktree (or the integrated candidate during checks) and a private
temporary filesystem; system runtime files are read-only, the host environment
is cleared, and the network namespace is unshared. The model provider remains
in the host process and uses its configured provider route. Hosts without
Bubblewrap, and non-Linux hosts, fail closed before command execution. A Git
worktree alone remains filesystem and branch separation, not an OS sandbox.
Configured commands must resolve to direct executables in the supported system
or Rustup runtime paths. Snap dispatcher aliases are rejected because their
launcher requires host paths that are not mounted into the sandbox.
Rustup resolution includes installed `~/.rustup/toolchains/*/bin` directories,
preferring the configured default toolchain; the selected Rustup runtime is
mounted read-only and its compiler tools are available to Cargo subprocesses.
Policy checks may also mount only `~/.cache/ms-playwright` read-only beneath
the temporary sandbox home when that cache exists. The sandbox receipt records
these runtime paths. The rest of the host home remains unavailable. The
repository suite uses `--factory-policy-check` inside this boundary and skips
only the nested-Bubblewrap integration case, which is run separately on the
host; all other configured suite checks remain active.

Factory Git operations resolve the host Git executable before spawning it and
run with system/global Git configuration disabled and a private empty hooks
directory. The executable-setting scan reads effective repository and linked-
worktree configuration. Worktree checkout, candidate inspection and merge fail
closed when it finds executable merge drivers, filters, textconv or remote
helpers, credential helpers, SSH overrides, or URL rewrites. Factory fetch,
remote inspection and push revalidate the configured fetch or push URL and pass
that URL directly to Git. GitHub HTTPS pushes use the authenticated GitHub CLI
credential helper; SSH pushes use the resolved SSH executable with user SSH
configuration disabled and strict host-key checking. These host Git operations
are separate from the Bubblewrap boundary used for agent commands and checks.

## Factory run lifecycle

1. **Validate inputs.** Read a bounded UTF-8 Markdown spec and policy from the
   selected workspace. Record normalized relative paths, content hashes, and
   the clean base commit. Reject symlinked inputs, invalid policy, missing
   acceptance criteria, or a dirty base unless the host has an explicit
   reviewed dirty-base workflow.
2. **Triage and plan.** Provide the model only the pinned spec, policy summary,
   and bounded repository inventory. Return a requirement-to-task and
   requirement-to-check map with a short rationale connecting each criterion
   to implementation work and check evidence, a proposed task DAG, scope
   assumptions, and unresolved questions. Audit risks, gaps and coverage
   issues remain authorization blockers until a human resolves them. Do not
   start tasks. Unresolved decisions that affect
   architecture, security, persistence, or user-visible behavior block
   authorization.
3. **Authorize.** Show the exact spec and policy hashes, base commit, proposed
   task graph, per-role permissions, effective task executable list, commands,
   budgets, and external access. One explicit approval authorizes only this
   immutable run. A changed input, policy, base commit, task permission, or task
   graph invalidates authorization. The current invocation allowlist can later
   narrow the saved executable list but cannot add commands to the run.
4. **Execute.** Prepare one task worktree per task from the pinned base. Assign
   non-overlapping file ownership where possible. Dependencies run only after
   their prerequisites have completed. Manually selected task graphs retain
   explicit result approval; plan-generated tasks use final integrated review
   as their result gate.
Run approval for plan-generated tasks is scoped to the factory authorization;
all native tool, command allowlist, and host permission checks remain active.
The host runs those tasks sequentially under a per-run lock, reduces each
retry's timeout to the remaining cumulative time budget, and blocks outbound
provider requests when the remaining model-call allowance is exhausted. The
same model-call ceiling includes independent-review requests and retries; each
review HTTP attempt is recorded before it is sent so interrupted reviews cannot
silently reset their allowance.
5. **Integrate and verify.** After all tasks complete and any configured task
   results are approved, merge their commits in dependency order into a separate
   candidate worktree. Merge conflicts stop the run for human resolution.
   Execute policy-required checks against the integrated candidate. Record
   exact argument vectors, exit status, bounded output, timestamps, and
   candidate SHA for each check.
6. **Review.** Require an independent review of the complete integrated
   candidate and human acceptance. Plan-generated task drafts rely on this
   final review instead of per-task human result approval; task graphs that
   were not generated from a validated factory plan retain their configured
   result-review gates. Review inputs include the pinned spec and policy, requirement map,
   complete integrated diff, candidate SHA, and current check receipts. Any
   candidate change makes prior review and verification evidence stale. Here,
   independent means a separate bounded model call with no tools over the saved
   candidate evidence; the configured review route may use the same provider or
   model as implementation. The review receipt does not claim model diversity
   or replace human acceptance.
7. **Publish draft PR.** Show the exact repository, base, candidate branch,
   head SHA, diff summary, requirement coverage, check results, and review
   findings. Require explicit confirmation before pushing and creating a draft
   PR. If an external write has an uncertain outcome, inspect GitHub before
   retrying; never repeat it automatically.
8. **Human PR review.** The PR remains a draft until a human chooses to mark it
   ready. Merge is performed through the repository's normal protection and
   approval rules and is outside the factory.

Local run and task-setup leases serialize factory, task, and worktree setup
operations within one installation. Each lease carries an owner token; release
preserves a replacement lease if its token changed. If a process exits and
leaves a stale lease, the CLI preserves it and fails closed. After checking
that the recorded process is gone and reviewing the run or setup state, a human
must remove the stale lock file before retrying. Shared-board leases are not
implemented by this local mechanism.

## Evidence contract

Every factory run records:

- factory run ID and schema version;
- relative spec and policy paths, SHA-256 hashes, and the repository base SHA;
- the approved task graph, task IDs, task permission snapshots, authorization-time
  effective task executable list, and requirement
  coverage file path/hash and normalized map;
- the OS sandbox profile/version, resolved executable paths, writable mounts
  and network boundary available to task commands and policy checks;
- each task attempt ID, branch, candidate commit, result-review decision (or
  explicit `not_required` for a plan-generated task), and
  verification receipt;
- the integrated candidate branch, base SHA, and exact head SHA;
- final command receipts and independent review decision bound to that head SHA;
- PR publication attempt, provider result, URL, number, and published head SHA.

The host, not model text, derives hashes and command outcomes. Evidence is
`passed`, `failed`, `stale`, `unavailable`, or `not-run`; missing or stale
evidence never counts as success. The PR body links requirements to tasks and
checks, preserves the plan rationale for each mapping, and summarizes remaining
limitations without treating model claims as proof.

## Failure behavior

Stop and preserve worktrees and evidence on invalid inputs, changed source
hashes, requirement conflicts, unsupported policy fields, permission denial,
provider failure, budget exhaustion, task failure, failed checks, failed or
stale review, merge conflicts, candidate drift, or uncertain external writes.
Retries require a fresh run authorization when they would change the candidate,
spec, policy, permissions, or external effect. No failure path auto-merges or
auto-publishes a non-draft PR. The headless CLI exits with status 2 for a
blocked factory preflight, a run stopped before all tasks complete, or a
publication reconciliation that finds no matching draft PR; thrown stage
errors also exit nonzero. Automation must inspect these outcomes before
advancing to another stage.

## Acceptance criteria

- A spec and policy produce a reviewable task plan with explicit requirement
  coverage and unresolved decisions; planning writes only the requested inert
  plan artifact and makes no code or task-board changes.
- Importing the plan creates drafts only. Run authorization displays and pins
  the exact source revisions and effective permissions.
- A run cannot start if its spec, policy, base commit, task graph, or permission
  snapshot differs from the authorized values.
- Task commands and integration checks execute through literal argument vectors
  inside the authorized OS sandbox, with no silent host execution fallback.
- Integrated check and review receipts identify the candidate head SHA; any
  change invalidates them.
- Path-policy violations, missing checks, failed checks, missing reviewer
  approval, stale evidence, and uncertain publication outcomes all block the
  next stage.
- Draft PR creation shows the exact outgoing branch and requires an explicit
  user action. The PR is not marked ready and no merge is performed by the
  factory.
- Offline deterministic runs cannot claim live research, code changes, passed
  verification, review approval, or PR creation.

## Non-goals

- Automatically deciding product behavior or filling missing requirements.
- Granting permissions through agent profiles, skills, spec text, or model
  agreement.
- Automatically approving, marking ready, merging, or deploying a pull
  request.
- Treating GitHub Actions or a local test command as proof for a different
  candidate SHA.
- Supporting multiple PR providers in the first implementation.

## Implementation and qualification map

The headless CLI implements a run-level path in addition to the earlier
per-task path. `factory plan` asks a confirmed, three-round no-tools Planning
route to propose a task DAG, rationale-bearing requirement-to-task/check coverage, assumptions
and unresolved questions from the pinned spec, policy summary and bounded
repository file inventory. It writes one inert plan JSON file and leaves code
and the task board unchanged. `factory import-plan` revalidates the
spec/policy hashes,
shows the exact proposal and adds drafts only. The plan file can also supply
coverage to authorization; audit questions, risks, gaps and coverage issues
remain blocking until a human resolves them in the reviewed plan. `factory authorize`
pins the Markdown spec, policy, requirement coverage file, exact selected task
DAG, task permission snapshots, finite per-task run-time ceilings, and a clean
origin base SHA in a private local run manifest. `factory prepare` creates task
worktrees at that pinned SHA. `factory run` queues and executes plan-generated
tasks in dependency order using the already authorized task settings, and
creates a host-managed local Git commit from each successful task's validated
worktree changes before marking that task complete. The model does not need Git
command permission to leave merge-ready output. The host rejects protected,
denied, specification, policy, coverage and private runtime paths, and commits
only regular files through Git plumbing with filters and hooks disabled. The
run stops on the first failed, paused, interrupted or otherwise incomplete
attempt. It does not retry failed work. Plan-generated tasks rely on the final
integrated review; manually selected task graphs retain their task-level review
gates.
`factory integrate` merges completed task commits in dependency order
into a separate candidate worktree; a conflict leaves that worktree intact for
human resolution. `factory verify` runs literal-argument policy checks on the
integrated SHA. `factory review` sends the complete redacted diff (up to 1 MiB)
in non-overlapping 32 KiB segments to a separately configured no-tools review
route, synthesizes the segment findings, then asks the human to accept them.
`factory publish-run` confirms the exact outgoing
branch and creates a GitHub draft PR. A publication attempt is recorded before
the external write so uncertain outcomes cannot be retried through the normal
path. No path marks a PR ready or merges it.

The VS Code Multiplexer exposes planning, reviewed draft import and run-level
stages in its **Spec-to-PR factory** menu. Planning uses the configured HTTP
Planning route, writes a new plan file inside the workspace, and leaves the
board unchanged. Import validates the plan against its pinned spec and policy,
shows task permissions, requirement coverage, the planning audit and unresolved
questions, then adds drafts only after confirmation. Inspect opens the full
saved evidence JSON in an editor document. After publication or reconciliation,
VS Code validates the saved PR URL against the authorized repository and offers
an explicit open action. On a local board, the editor can authorize,
prepare, run, integrate, verify, independently review, publish, inspect and
reconcile a factory run. It calls the same revision-checked factory CLI engine
and uses the headless host for budgeted task execution; it does not route
factory-bound tasks through the ordinary Multiplexer runner. Planning and draft
import work with a shared board, and read-only spec/policy/sandbox validation is
available there. Authorization through publication remains unavailable on a
shared board. Shared Multiplexer board writers now use the provider-enforced
coordination-head CAS on Qdrant, SurrealDB, OpenSearch, and Elasticsearch; Weaviate keeps
the legacy append and conflict path. The conditional head currently protects
the board pointer only. Factory stages do not yet bind an active run, task
reservations, fence, and transition pointer through it, and independent
multi-install qualification remains open. The current run manifest and receipts are local files under
`.codingagentlib/multiplexer/factory-runs`; therefore a provider lease alone is
insufficient. Shared execution must also persist immutable manifests,
transitions and task/candidate Git objects in the shared store, bound to the
same head and fence, before another installation can inspect, resume, or
reconcile that run. A provider head without portable run artifacts cannot
reconstruct the local task worktrees or candidate. The editor surfaces blocked preflight, stopped
task runs, and unreconciled publication as warnings, and refreshes the task
board after run and reconciliation stages. See the [remote workspace store
specification](REMOTE-WORKSPACE-STORE-SPEC.md).

Planner rationales make the relationship between each criterion, implementation
tasks and named checks visible in review and the eventual PR body. They remain
model-proposed explanations; requirement-map quality qualification is still open.

Policy v1 now enforces base branch, task/run/model-call ceilings, edit and
command permission ceilings, per-task native tool allowlists, executable
allowlists, required literal-argument checks, protected and denied path
prefixes, optional independent review, and optional GitHub repository identity.
A path policy entry blocks that exact path and descendants;
glob patterns are not supported. The existing per-task PR route remains for
non-factory tasks when policy does not require independent review. Factory-bound
tasks and policies that require independent review block per-task publication.

Open acceptance work remains: requirement-map quality qualification, shared-
board run-level execution (provider-enforced conditional writes and fencing,
shared manifests, receipts and Git artifacts bound to that fence; the bundle
helpers now exist but the stage runner does not call them; see the
[remote workspace store specification](REMOTE-WORKSPACE-STORE-SPEC.md)), live
provider/GitHub qualification and actual human acceptance of live PR evidence,
plus broad runtime qualification of the Linux Bubblewrap boundary. The offline
demo was accepted for offline deterministic orchestration only. The fixture-
backed installed-VSIX factory stages now pass on Linux
x64; other platforms and live integrations remain open. macOS and Windows
currently fail closed for factory commands and checks. Diff review is capped
at 1 MiB. A full fixture-backed orchestration walkthrough now lives in
`scripts/demo-software-factory-offline.cjs`; its source-bound observed report is
retained at
[`specs/evidence/software-factory-offline-demo-2026-12-11-source-bound-v13.json`](evidence/software-factory-offline-demo-2026-12-11-source-bound-v13.json).
The demo exercises local Git/worktree stages and uncertain-publication
reconciliation while blocking network APIs, but planner, task execution,
policy checks, reviewer and GitHub results are simulated. The
[prior Flow Auditor evidence review](evidence/software-factory-offline-review-2026-12-11-source-bound-v10.json)
approved an earlier v12 full-repository candidate for deterministic offline
orchestration only. It independently reconstructed that candidate bundle and
dependency tree and verified the adjudicated-map byte-mismatch regression. The
audit did not rerun policy commands or contact external services; it does not
review the current source-bound offline v13 report or installed v15 package and
is not approval of live integrations, production or release readiness.
The review is not an approval of broader provider, publication, or release
readiness. The user accepted the offline scope on 2026-12-11; live provider,
review, publication and human acceptance remain unqualified. Simulated
receipts do not count as real integration evidence. Earlier receipts bind
prior source snapshots.

A separate local-host integration fixture runs the authorized `factory run`
through the actual CLI and native worker with a loopback OpenAI-compatible
provider. It observes one `write_file` action, a host-managed task commit, local
candidate integration, a passing Bubblewrap policy check, and the reviewed
state. Its planning and no-tools review callbacks are deterministic, the local
bare Git origin is mapped to a fixture GitHub identity for authorization, and
the task provider uses only loopback HTTP. The retained
[source-bound host execution evidence](evidence/software-factory-loopback-host-2026-12-11-source-bound-v10.json)
records the current Linux runtime, exact outcomes, and the extension source
snapshot hash. The offline demo report also records the extension snapshot and
the demo script hash. These are not live-provider quality or human-acceptance
evidence and do not qualify publication, shared-board fencing, or the installed
editor.

A source-bound [Chromium webview probe](evidence/software-factory-webview-probe-2026-12-11-source-bound-v11.json)
loads the production Multiplexer markup and client, opens **More tools**, and
checks the factory action, host command message, duplicate-launch guard and
settlement reset. It does not run the extension host or any factory backend
stage.

A source-bound [installed-VSIX UI run](evidence/software-factory-editor-vsix-2026-12-11-source-bound-v15.json)
on VS Code 1.148.0 Linux x64 passed 26 checks for its recorded earlier source
snapshot, including planning, reviewed
draft import, authorization, worktree preparation, fixture task execution,
integration, Bubblewrap verification, review acceptance, uncertain draft-PR
publication, and reconciliation without a second create attempt. It also
passed the existing Multiplexer and editor workflows. The local HTTP model
provider and `gh` command were deterministic fixtures; the GitHub identity
resolved to a local bare repository and no real PR or provider-quality result
was produced. Automated UI approval exercised the acceptance path but is not
actual human release acceptance. This qualifies the installed workflow only
for the recorded Linux x64 runtime; live integrations, human release review,
and other platforms remain open. The report retains the VSIX SHA-256,
source-snapshot SHA-256, harness SHA-256, observed stage outcomes, and limits.
It does not qualify the current v18 source snapshot. The current Linux x64
package includes the shared-run bundle helper, bounded pack preflight, and the approved
`run-rag-target.cjs` edit. Its
[source and artifact provenance](evidence/software-factory-editor-vsix-2026-12-11-source-bound-v18.json)
records source SHA-256
`76430abd4e452ed5fdc9d31aa4777768402efbd8ecc910370c0f20eff62f7127`
(276 files) and VSIX SHA-256
`faded77f40e7a139fbc4f8f18998793196637e131698388331afd88dfca7c7e7`
(7,151,792 bytes). The packaged and workspace example-script hashes both
equal `8415dcb762ba62c1a1c6326e3a63cf2efc3a8927c4ac65d35667c720ebab7202`.
Only packaging and provenance were run for v18; installed-flow tests were not
rerun, so the v15 qualification remains limited to its own snapshot.

The source-bound [Flow Auditor board-CAS review](evidence/software-factory-board-cas-review-2026-12-11-source-bound-v1.json)
approves the orphan filtering, lease-takeover guard, shared-run gate copy,
coordination-test registration, and evidence index for its recorded source
snapshot. It predates the shared run-store helper edits and does not review
them. It does not qualify live providers, shared factory execution, or release
readiness.

The historical source-bound [policy-check bundle report](evidence/software-factory-policy-bundle-2026-12-11-source-bound-v12.json)
records all three commands from `.github/software-factory-policy.json` passing
through the actual factory check runner in Bubblewrap against candidate
`bb7dcb482bace3491443e798ad7dc704b086dbb1`. The JavaScript suite passed 162
checks in sandbox-compatible mode and omitted only the nested-Bubblewrap
integration case, which also passed separately on the host. The Python and
Rust gates passed 51 and 7 tests. The report records a 1,744-file SHA-256
manifest (`cb300d75f96808ac…`), an explicit snapshot choice for 125 untracked
files, seventeen prior policy artifacts excluded from the snapshot, and a clean
scan of 1,744 candidate files for high-confidence credentials. The
[standalone candidate Git bundle](evidence/software-factory-policy-candidate-2026-12-11-source-bound-v12.bundle)
passed the runner replay to the exact commit, tree and manifest. The separately
retained [npm dependency archive](evidence/software-factory-policy-dependencies-2026-12-11-source-bound-v12.tar.gz)
matched its recorded SHA-256 archive, package-lock, and 8,641-entry
dependency-tree hashes during runner replay. The source fingerprint matched
the copied `codingagentlib/vscode` files, and the runner and policy hashes were
read from that same candidate snapshot; the package-lock was checked against
the candidate before and after the runtime dependency copy, with both mismatch
paths covered by the runner regression test. The benchmark scorer binds
specification, policy, approval evidence, both reference maps, the adjudicated
map and the generated plan to their retained file bytes. V12 also contains the
direct adjudicated-map byte-mismatch regression requested by the independent
v11 review. This evidence qualifies the recorded Linux x64 check run; it does
not qualify other platforms, live model quality, GitHub publication, or actual
human acceptance.
Reproduce the report from the repository root with:

```sh
node scripts/qualification/software-factory-policy-bundle.cjs \
  --output specs/evidence/software-factory-policy-bundle-2026-12-11-source-bound-vN.json \
  --bundle specs/evidence/software-factory-policy-candidate-2026-12-11-source-bound-vN.bundle \
  --dependencies specs/evidence/software-factory-policy-dependencies-2026-12-11-source-bound-vN.tar.gz \
  --include-untracked
```

The current [v39 source-bound run](evidence/software-factory-policy-bundle-2026-12-11-source-bound-v39.json)
passed all five configured gates: 171 JavaScript checks, 106 Python tests and
12 Rust tests. Its 1,909-file credential scan was clean. The retained Git
bundle replayed to the exact candidate commit, tree and manifest, and the
8,633-file npm dependency archive replayed to the same tree hash. The
373-file package source fingerprint covers the VS Code tree plus the canonical
JavaScript helper inputs and Rust crate; it matches the [v28 installed VSIX
report](evidence/vscode-installed-flow-2026-12-11-source-bound-v28.json).
The run qualifies only its recorded Linux x64 snapshot.

A separate [source-bound Bubblewrap boundary probe](evidence/software-factory-bwrap-probe-2026-12-11-source-bound-v8.json)
passed on Linux kernel `7.0.0-44-generic` with Bubblewrap `0.11.1` and Node.js
`v22.22.1`. It exercised the actual preflight and command-invocation path and
observed workspace writes, ephemeral `/tmp`, cleared environment, denied access
to a synthetic host-home marker, and blocked access to a host-loopback listener;
no external network request was attempted. This is scoped evidence for one
host, not broad sandbox qualification. The Linux boundary gate remains open
until the required runtime classes and fail-closed cases are reviewed.

A source-bound [fail-closed preflight probe](evidence/software-factory-bwrap-failclosed-2026-12-11-source-bound-v4.json)
passed 9 checks on the same Linux x64 host. Real code paths rejected filesystem
root and home candidates, an out-of-workspace working directory, an unavailable
executable, a non-bare command, and a NUL-containing argument. Three
dependency-injected cases also confirmed fail-closed behavior for a non-Linux
host, a missing Bubblewrap resolver, and an unrecognized Bubblewrap version;
those are simulated failures, not qualification of those host installations.
This supplements the boundary probe but does not close the Linux runtime-class
gate.

## Qualification evidence gates

Treat the following as release evidence requirements, not completed
qualifications. Record the environment, commands or UI path, artifact links,
observed result, and any limitations for each run. A gate stays open until its
evidence is reviewed and retained with the release decision.

### Requirement-map benchmark protocol

Use this protocol before inspecting the model-generated maps. Select at least
30 previously approved specification/policy pairs from real repository work,
with at least five cases in each represented area: user-visible behavior,
API/integration behavior, persistence or migration, configuration, and
security/permissions. Include both short and long specifications and retain
the source hashes and policy versions. Do not write benchmark cases to fit a
planner output.

Two reviewers independently prepare requirement-to-task/check reference maps
without seeing planner output. Reconcile disagreements into an adjudicated
reference map before running the planner. For every generated case, reviewers
then score each criterion against that reference for: complete task coverage,
correct task/check traceability, rationale support, surfaced material
questions and assumptions, and least-privilege permissions. Record raw
criterion-level decisions, severity, reviewer disagreement, adjudication, and
the exact planner/model/prompt version; do not report only an aggregate score.
Each retained case record includes a stable case ID, repository-relative paths
and hashes for the specification, policy, approval evidence, both blinded
reference maps, adjudicated map and generated plan, planner build and prompt
hash, model route/configuration, criterion-
level scores, permission findings, severity counts, and adjudication notes.

The preregistered pass thresholds are:

- 100% of criteria have a semantically correct task mapping; a structurally
  present but irrelevant task mapping counts as missing.
- 100% of criteria name an appropriate policy check, and at least 95% of all
  task/check links are judged correct and supported by their rationale.
- Zero critical or high-severity omissions, unsupported material assumptions,
  or unresolved decisions presented as settled behavior.
- Zero task permissions that reviewers find unnecessary for the mapped work.
- Every reviewer disagreement is adjudicated and retained before calculating
  the final metrics.

Any failure of a 100% or zero-tolerance threshold fails the benchmark even if
the averages pass. Keep per-area scores visible; a passing aggregate cannot
cover a failing represented area. A pass supports only the represented
specification areas, policy version, and planner/model configuration. Changes
to the planner prompt, output schema, policy semantics, or model route require
a new benchmark or a documented impact analysis before relying on the result.
Use the empty [map qualification worksheet](SOFTWARE-FACTORY-MAP-QUALIFICATION-TEMPLATE.json)
to retain the case hashes, criterion-level scores, permission findings,
disagreements, aggregate results, and release decision. Its `template` status
and empty case list are not qualification evidence; the map-quality gate stays
open until real cases and reviewer records are completed.

For each case, retain prior approval references and byte-bound evidence
artifacts for both the specification and policy, their exact hashes, the
acceptance-criterion count, two blinded reference maps, the adjudicated map,
and the generated plan. Keep these records as repository-relative files so
the scorer can verify each artifact's current SHA-256 before calculating a
score.
Each criterion records mapping/check decisions, whether each task/check link's
rationale is supported, surfaced questions, unsupported assumptions, settled
unresolved decisions, and severity. Both reviewers assess every task permission
grant; retain each assessment and adjudicate every disagreement. Once the
worksheet is complete, run
`node scripts/qualification/software-factory-map-score.cjs --input MANIFEST.json --root REPOSITORY`.
The scorer checks recorded fields, resolves canonical repository-relative
paths for source, approval-evidence, reference-map, adjudicated-map and plan
artifacts beneath `REPOSITORY`, verifies their SHA-256 values against the
current regular-file bytes, then reports exact aggregate and per-area
thresholds. Each specification and policy approval reference must include a
retained evidence artifact path and hash. This verifies artifact integrity,
not the authority or truth of the approval reference, genuine reviewer
independence or blinding, or semantic judgments.
A passing score remains pending human review and a release decision.

- **Requirement-map quality:** Evaluate a representative set of approved specs
  and independently prepared reference maps. Have reviewers adjudicate
  requirement coverage, task/check traceability, unsupported assumptions, and
  omissions. Retain the cases, adjudication notes, and measured results; define
  acceptance thresholds before using the qualification to claim production
  readiness.
- **Shared-board execution:** Implement provider-enforced conditional task-run
  leases with fencing, then exercise concurrent starts, lease expiry and
  takeover, stale writers, and retry/reconciliation across at least two
  independent installations. Retain provider operation evidence and assert
  that only the current lease owner can append authoritative run transitions.
  Local sibling detection alone does not close this gate.
- **Offline deterministic demonstration:** Run a fixture-backed flow with
  deterministic planner, model, provider, and GitHub substitutes, and record
  that no external service was contacted. The demonstration must show plan
  validation through draft PR preparation and reconciliation behavior without
  representing simulated execution, checks, review, or publication as real
  evidence. Any execution receipt not produced by the fixture remains
  `not-run`; the demonstration does not qualify live integrations.
- **Installed editor and live GitHub:** The source-bound Linux x64 VSIX run
  above exercises all supported factory stages with deterministic local
  provider and GitHub fixtures, including an ambiguous create result and safe
  reconciliation. This closes the installed-workflow path for that recorded
  runtime only. Separately exercise a disposable repository against real
  GitHub draft creation, retain the PR identity and evidence, and review the
  actual human acceptance path; no fixture may count as a real PR, live model
  quality result, or human release decision.
- **Linux Bubblewrap boundary:** On each supported Linux runtime class, retain
  evidence that a command cannot access the network, inherit sensitive host
  environment values, read or write host paths outside the declared mounts, or
  write outside the authorized workspace and temporary area. Include denied
  operation results and verify that unavailable or misconfigured Bubblewrap
  blocks execution without an unsandboxed fallback. macOS and Windows remain
  blocked until their own boundaries receive equivalent qualification.
  The retained boundary and fail-closed probes cover one runtime and a subset
  of these operations; they do not close this gate.
