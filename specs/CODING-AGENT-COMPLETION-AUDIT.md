# Coding-agent and SuiteDB completion audit

Audit date: 2026-11-28. Goal remains active. This records implementation evidence
and the production qualification still required by the user's added database scope.
It does not redefine production readiness as passing local unit tests.

| Requested requirement | Authoritative current evidence | Finding |
| --- | --- | --- |
| Assess missing coding-agent features and implement confirmed gaps | `CODING-AGENT-GAPS.md` CG-1..CG-13; actual controller/runtime paths and host regressions | Thirteen confirmed gaps implemented and verified; this is a source-backed functional assessment, not an exhaustive market-feature or release-readiness claim |
| Owned vector/graph database | `python/database.py`, document/vector/edge persistence, namespace revisions, atomic batch/graph validation tests | Implemented on SQLite WAL/FULL with exact cosine search and bounded directed traversal |
| Modern protocols including HTTP | JSON API; MCP 2026-07-28 stdio and HTTP; official TypeScript client 2.4.0 peer check | Independent discovery, typed tools, query results, errors, write denial and metadata passed over both transports |
| Python, JavaScript/TypeScript, Rust SDK integration | Export/client source, isolated package/wheel imports, JS contract checks and Rust portable/client tests | Implemented; remote authenticated TLS remains a host-owned transport, not an implicit network permission |
| App integration | Every live registered app loads the browser client; actual Chrome roundtrips across 25 apps | Verified client loading and document/vector/graph/revision operations; existing app document formats remain distinct |
| Coding-agent/VS Code integration | Permission-checked Python and native tools; exact VSIX installed in disposable VS Code 1.147.0 profile | Database discovery/permission denial and group routing/receipts passed using installed artifact modules through the editor test-host entry point |
| Production storage safeguards | Crash/reopen, rollback, revision races, integrity, backup/reopen/vector/graph checks, private files, source disappearance and capacity-edge update tests | Verified in local integration tests; operator checks no longer initialize unrelated SQLite files |
| Shared-server authentication and transport | ASGI factory, exact namespace grants, TLS/host/origin checks, admission/body limits, cancellation-safe accounting, RFC 7662 verifier | Implemented; 17 TLS/security checks and independent OAuthLib grant/introspection/revocation checks passed |
| Capacity measurement | 10,000 × 128-dimensional vectors, 10,000 edges, 100 writes/8 writers, backup/reopen/integrity run | Passed one local measurement; observed exact-search mean 387.240 ms/p95 449.800 ms, not a promised SLO |
| Production qualification for intended deployment | User confirmed local desktop/server first, with HTTP JSON and MCP; current local workload, installed-editor and all-app checks are recorded in the status report | Local bounded deployment qualified; public ingress/issuer acceptance remains outside this initial deployment profile |

## Current artifacts and checks

- VSIX `/tmp/codingagent-suitedb-judge-linux-x64.vsix`, SHA-256
  `1a08ac79a0d9afe3d082b00add6b90f533f41c0206edc03c82e15f6578f3a585`.
  Installed artifact tests load exact installed files via VS Code's test-host
  development entry point, not the checkout's Controller/Worker modules.
- Python wheel `/tmp/suitedb-completion-wheels/codingagentlib-0.1.0-py3-none-any.whl`,
  SHA-256 `8eca41b768bb1485c543dd03155795d17190a98cccbed324787f392d8d82efa8`.
  Isolated installed wheel executed vector storage/integrity and deployment imports.
- Required Python/server gate plus feature/database/ASGI/OAuth checks: 94 tests, OK.
- Suite gate: 161 checks, 0 failures. Extension Node gate: 177 passed.
- Rust portable core/beyond-ReAct/judge gate: 14 passed. Native/provider regression
  evidence: 24 passed. These are separate from platform/live-provider qualification.
- Official MCP client peer: `@modelcontextprotocol/client` 2.4.0,
  pinned protocol 2026-07-28, 10 exercised checks, stdio and HTTP.
- OAuth peer: OAuthLib 3.2.2 protocol engine with test persistence/validator hooks,
  actual client-credentials issuance, introspection and revocation over TLS.

The database profile is a bounded single-node store. Distributed consensus, ANN
search, PostgreSQL/Bolt/Cypher/SPARQL compatibility, public deployment and broad
cross-platform release qualification have not been claimed. See DATABASE-SPEC.md,
RELEASE-QUALIFICATION-SPEC.md and the dated status report for their boundaries.


## Resumed graph API audit

CG-12 adds relationship properties/filter/cursor inspection and individual unlink
across clients, agent runtimes, MCP and authenticated ASGI. Existing artifact/test
identities above are historical; see the latest status-report graph refresh for
new package identities and observed checks. Deployment qualification still requires
the intended target and workload; this implementation work does not replace it.


CG-13 fixes the native HTTP cap that rejected valid maximum-size search results.
Actual maximum-shape worker and oversized-response boundary tests provide evidence;
this does not replace production deployment/workload qualification.

## Confirmed local deployment refresh

The user selected local desktop/server and HTTP JSON plus MCP on 2026-11-28.
The latest local checks therefore do not depend on obtaining a public OAuth issuer.
Startup/operator schema validation now rejects unrelated, incomplete or
non-cascading stores before mutation, and initialization is transactional.
The dedicated editor-host test now performs actual vector/graph HTTP operations,
including through the installed preview VSIX. Full evidence and the bounded
10,000-document workload measurements are in the latest status-report entry.
