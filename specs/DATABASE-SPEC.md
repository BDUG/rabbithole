# SuiteDB specification

SuiteDB is an owned, local-first document/vector/property-graph service built on
SQLite transactions, WAL and FULL synchronization. It does not implement PostgreSQL,
Bolt, Cypher, SPARQL or approximate nearest-neighbor wire compatibility.

Confirmed deployment scope (2026-11-28): local desktop/server first, with HTTP
JSON and MCP as the required protocols. Shared remote identity-provider/ingress
qualification is an optional separate deployment profile. Local qualification
requires actual app roundtrips, installed-editor native HTTP operations, isolated
SDK package checks, crash/reopen and backup/restore checks, bounded-workload
measurements and the repository verification gates. Exact search remains bounded
at 10000 documents per namespace; measurements do not establish a latency SLO.

## Contract
- Version 1 JSON commands: `put`, `get`, `delete`, `search`, `link`, `traverse`,
  `edges`, `unlink`, `health`, `batch`. Every data operation requires an explicit namespace.
- Documents have IDs, JSON properties, optional finite nonzero vectors and
  monotonically increasing revisions. Writes/deletes support `expectedRevision`;
  zero means create only. Conflicts never overwrite newer data.
- Vector dimensions are fixed per namespace. Search is exact cosine similarity,
  ordered by descending score then ID, with bounded result limits.
- Directed labeled edges reference existing documents in the same namespace.
  Deleting a document cascades its edges. Traversal is cycle-safe and bounded.
  `edges` returns properties with source/target/label filters and bounded keyset
  pagination; `unlink` removes one exact labeled relationship without removing
  documents. Removal requires write permission and participates in atomic batches.
- Batch writes are atomic. Input lengths, vector dimensions, traversal and search
  work are bounded. No input is executable and no arbitrary SQL is exposed.
- Local Python API and suite HTTP JSON endpoint `/api/database` share the contract.
  HTTP uses the existing localhost/same-origin/custom-header checks. Database and
  journal files must never be statically served. No permissive CORS.
- JavaScript browser/Node, Python and Rust hosts can use injected JSON transports;
  network access, authorization and agent write policy remain host responsibilities.

## Acceptance
Durable reopen, rollback, revision races, invalid vectors/dimensions, namespace
isolation, dangling-edge rejection, cascading deletion, cycles, bounded traversal,
HTTP origin/body restrictions and SDK transport contracts need deterministic tests.
Production qualification additionally requires backup/restore drills, realistic load
measurement, installed VS Code and browser flows. Record actual evidence separately.
The private operator CLI must reject missing source paths and existing backup
destinations. Integrity checks cover SQLite structure and foreign-key consistency;
backup drills must retain document, vector-ranking and graph-query behavior.
An existing edge remains updateable when its namespace reaches the edge limit.
Startup must validate an existing store's table, primary-key and foreign-key
structure before changing journal mode or schema. Only an empty version-zero
SQLite file may be initialized; unrelated or incomplete stores must remain
untouched. Operator open/check must validate structure, not just user_version.

## Modern agent protocol

A dedicated read-only `/api/database/mcp` endpoint implements MCP 2026-07-28
stateless JSON responses: `server/discover`, `tools/list`, `tools/call` with
required per-request metadata and mirrored HTTP headers. It advertises only query
tools, requires the same localhost boundary, rejects version/header mismatches,
and has no sessions or server-initiated streams. Existing `/api/mcp` remains the
separate legacy coding runtime endpoint. A direct stdio entry point may explicitly
enable database writes; HTTP never enables writes implicitly.

## Authenticated shared-server boundary

`DatabaseASGI` supplies an optional deployment boundary for a production ASGI
server behind trusted TLS ingress. It requires a configured HTTPS resource,
authorization-server metadata and a host-owned async token verifier. A valid
principal carries exact namespace read/write grants; no prefix or wildcard grants
are inferred. All batch members must be authorized before any execution. MCP
remains read-only and must use the same namespace authorization. No forwarded
identity header, unverified JWT, static file route or permissive CORS is accepted.
Authentication exceptions/timeouts fail closed. Admission/body/time limits apply;
cancelling an in-flight transaction retains its slot until the outcome is known.
Production qualification must additionally verify the actual OAuth issuer,
audience/expiry/revocation checks, TLS ingress, proxy trust and deployment load.

The built-in RFC 7662 adapter uses host-configured verified HTTPS introspection
with client-secret Basic authentication, no redirects or environment proxies,
bounded JSON responses and no token cache. This profile requires strict active,
issuer, intended audience, subject and expiry claims, checks optional not-before,
and maps scopes through host-owned exact namespace grants. Missing, malformed,
expired, inactive, wrong-issuer or wrong-audience claims deny access. Deployments
using other issuer authentication methods retain the async verifier interface.


## Transport capacity invariant

The native loopback client must accept documented maximum-size direct JSON
results: 100 search hits with up to 256 KiB properties and 4096 vector components
per hit. It retains a 64 MiB response cap (including headers), rather than the
previous 32 MiB cap that rejected valid results. Requests remain capped at 1 MiB.
Actual real-HTTP/native-worker tests must exercise the maximum result shape.
