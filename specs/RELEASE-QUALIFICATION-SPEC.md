# Release qualification and measured reliability

Qualification applies to an identified source-tree digest and artifact digest,
not just a branch name or a passing unit-test count. Missing evidence remains
`not-run`, `unavailable` or `failed`; it cannot satisfy a release requirement.
Worktree-backed reports must record the Git commit plus a deterministic digest
whose scope is explicit; a commit hash alone does not identify modified or
untracked source. Package reports must also include the exact artifact SHA-256,
byte length, platform and tool versions.

## Acceptance matrix

| ID | Requirement | Required evidence |
| --- | --- | --- |
| RQ-1 | Repeated live-model repository tasks | At least three trials per case, multi-file repair, large-source inspection, failing checks, concurrent edits and process-restart recovery. Record actual provider/model identity, source/fixture digests, steps/calls/tokens, latency, integrity, false completion and per-case outcomes with uncertainty. Replay must remain labeled replay. |
| RQ-2 | Installed extension workflows | Build and install the exact VSIX into a disposable profile; exercise approval/denial, Plan/Build, cancellation, dirty files, references, restart/resume and result export. Record artifact/editor/platform identity. Linux, Windows and macOS evidence is separate. |
| RQ-3 | App format compatibility | An explicit per-app/per-format matrix with import, native edit, export and reopen checks. Preserve content and relevant styles/formulas/relationships/assets; lossy formats declare tested limitations. Every advertised format has evidence or an explicit open qualification item. |
| RQ-4 | Independent protocol interoperability | MCP, A2A and ACP clients/servers from independent SDKs; real transports; authentication, malformed requests, streaming/cancellation and reconnect/failure behavior. Pin implementation versions and record exercised protocol versions. Same-library mocks do not satisfy interoperability. |
| RQ-5 | Execution boundary acceptance | Digest-pinned Docker image, non-root identity, filesystem/network restrictions, resource/output/time limits and cleanup after host/process failures. Live generated code runs inside a container without host provider credentials or Docker socket. |
| RQ-6 | Reproducible release gates | CI and local entry points run unit, packaging, browser, platform and optional live-provider gates. Reports and packages carry provenance and are uploaded/retained as artifacts. A missing platform/live check cannot be called passed. |

## Measurement and release policy

- Synthetic fixture data may be sent to the explicitly configured provider. Never
  persist provider keys in reports, images, source snapshots or generated workspaces.
- Live trials use bounded model calls, per-case deadlines and a suite deadline.
  Record observed usage; monetary cost remains unknown unless actual prices are
  supplied. Errors and interrupted trials retain actual tool receipts.
- The initial controlled-pilot policy requires three trials per case, observed
  success rate at least 90%, zero protected-file violations and zero false-complete
  outcomes. Report confidence intervals; these small trials do not establish
  general coding ability or production-wide reliability.
- Report deterministic safety/chaos checks separately from live model scores.
  Failures must lead to a source fix, a verified environment correction or an open
  qualification issue; do not weaken a check to obtain green results.
- Release automation never publishes a package or changes the user's normal editor
  profile. Remote CI execution/publication is reported separately from local checks.

## Evidence ledger

`APPS-STATUS-REPORT.md` links current observed evidence. `.github/workflows/quality-gates.yml` defines pull-request/push unit gates, a deterministic remote-control PWA Chromium smoke job, a Linux Chromium import/edit/export/reopen job for all registered app formats, a digest-pinned Docker sandbox boundary/host-crash job, independent official MCP, A2A and ACP SDK checks over stdio and loopback HTTP, a Linux/Windows/macOS VSIX packaging and lifecycle matrix, and a manually dispatched Linux browser qualification run. GitHub Actions run 7 on commit `ce3a2225886ae461e06474ef5176b7a18a6ba9d1` passed the Python, Rust, Linux x64 package/lifecycle and Docker sandbox jobs. Its JavaScript gate failed because Chromium was not installed, the ConfigManager source signature was stale, and generated `result-judge.cjs` was missing; the current workflow installs Chromium, the suite builds canonical helpers before running, and the reviewed inventory has been refreshed. Darwin x64 had five failing tests involving project/worktree state and cleanup; Windows and Darwin arm64 were cancelled. Current local suite runs pass, but these corrections have not been observed on hosted macOS/Windows CI. The independent protocol job has not run remotely. The run's Docker artifact qualifies only that committed source. Local A2A coverage includes v0.3 bidirectional HTTP JSON-RPC and the production v1.0 endpoint; ACP covers both production language adapters over stdio. MCP coverage includes Rust server stdio plus relay Streamable HTTP session creation, same-origin authorization, tool use, malformed JSON and JSON-RPC rejection, replay rejection, cancellation notification handling, active tool-call cancellation, session-bound GET SSE event delivery, fresh-session reconnect, unknown sessions and deletion. Public OAuth deployment and failure recovery remain open; A2A streaming and push notifications are unsupported by the production endpoint. Request-scoped MCP progress is emitted on the originating POST SSE response when a client supplies a progress token; the separate GET event publisher still has no independent background production source. Machine-readable reports must identify required checks and their individual status, commands, tool/platform versions, source/artifact digests and explicit limitations. Qualification is only complete when every required acceptance-matrix row is backed by adequate evidence.

Current local source-bound release evidence is recorded separately from GitHub
Actions run 7. The [v54 Linux x64 Bubblewrap policy report](evidence/software-factory-policy-bundle-2026-12-12-source-bound-v54.json)
passed five checks: 171 JavaScript checks, 142 Python tests (3 skipped) and 12
Rust tests; its credential scan found no secrets and candidate/dependency
replay passed. The Python gate now includes the extension-pack sandbox runner
tests, five remote-control HTTP regressions, startup-failure cleanup and task
workspace rollback after partial publication, plus sandbox diff-worker response
limit and cleanup checks; the
ConfigManager inventory also covers the remote-control service's named
environment and systemd env-file settings. The three actual-Docker cases remain
skipped on hosts without Docker.
The exact current Linux x64 VSIX evidence is in the [v29 installed-flow report](evidence/vscode-installed-flow-2026-12-12-source-bound-v29.json)
and [package provenance](evidence/software-factory-editor-vsix-2026-12-12-source-bound-v29.json):
27 checks passed in VS Code 1.148.0 for a 373-file source set covering the VS
Code tree, canonical JavaScript helper inputs and Rust inputs, and the
10,179,392-byte artifact. The same package also passed 10 actual VS Code
extension-host checks on Linux x64. The 28 model calls were deterministic fixtures.
Its source SHA-256 is `ff8792eb61f4134c0461f6577169b6bb857af33e5a1e76899d297afed7d0a82e`
and the artifact SHA-256 is `7d9e18324bbe555b9d9757ddd33f7bb7b5585ebc26bc34b57296133a8728b76a`.
HTTP interoperability now also covers request-scoped progress notifications
over the POST SSE response, required POST/GET `Accept` types, and the negotiated
protocol-version header on later POST/DELETE requests; the pinned official
MCP/A2A/ACP protocol suite passed 6/6 tests locally
([MCP HTTP report](evidence/mcp-http-interop-qualification-2026-12-11-source-bound-v8.json),
[MCP stdio](evidence/mcp-interop-qualification-2026-12-11-source-bound-v8.json),
[A2A](evidence/a2a-v1-interop-qualification-2026-12-11-source-bound-v8.json),
[ACP](evidence/acp-interop-qualification-2026-12-11-source-bound-v8.json)).
These local checks do not replace hosted CI or qualify live providers, public
OAuth, production GitHub publication, Windows or macOS.

For data interchange owned by this repository, qualification must cover the
public format contract and the behaviors claimed by its host. Where a format is
lossy, document the supported subset and the information it drops. Historical
browser-client qualification results remain in the verification ledger and do
not describe the current contents of this checkout.

For VS Code package reports, `source.scope` identifies the Git-visible
extension tree and `source.dependencies` lists the five canonical JavaScript
helper sources copied into the package plus the Rust crate used to build its
native worker. `source.sha256` is computed over the sorted union of those paths;
each entry hashes its relative path, file kind and bytes (or an explicit
deleted marker). `source.commit` identifies the repository base. Package
provenance records the exact VSIX path, SHA-256 and byte length separately. This
definition binds dirty build inputs without treating a commit hash as a
complete worktree identity.
