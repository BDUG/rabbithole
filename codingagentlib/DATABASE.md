# SuiteDB: documents, vectors and graphs

SuiteDB is the suite-owned local database API backed by SQLite. It stores JSON
documents, normalized vectors and labeled directed edges in one transactional
store. Search is exact cosine similarity, capped at 10000 documents per namespace;
it is suitable for bounded local collections. It does not claim distributed
availability or ANN performance. See [requirements](../specs/DATABASE-SPEC.md).

Start the normal suite relay (`python3 -m server --help` for configuration). The
store lives beside its relay configuration in `database/suite.sqlite3`. It is
excluded from static serving and agent file tools. Every registered app loads the browser client and can use the same
same-origin `POST /api/database` endpoint; this does not migrate their native
IndexedDB/local storage or change document formats.

## Python, JavaScript and Rust hosts

Python direct local storage (standard library only):

```python
from codingagentlib import Database
store = Database('/tmp/example-suitedb/data.sqlite3')
store.dispatch({'op': 'put', 'namespace': 'example', 'id': 'a',
                'properties': {'text': 'A note'}, 'vector': [1, 0]})
print(store.dispatch({'op': 'search', 'namespace': 'example', 'vector': [1, 0]}))
store.backup('/tmp/example-suitedb/backup.sqlite3')  # requires a new path
```

JavaScript/TypeScript Node or bundled import:

```js
const {DatabaseClient} = require('./javascript/database.js');
const db = new DatabaseClient({namespace: 'example', endpoint: 'http://127.0.0.1:8000/api/database'});
await db.put('a', {text: 'A note'}, {vector: [1, 0], expectedRevision: 0});
console.log(await db.search([1, 0]));
```

A plain browser page loads `codingagentlib/javascript/database.js` and uses
`new SuiteDatabase.DatabaseClient({namespace: 'app:project'})`. Its default endpoint
is `/api/database`; use the suite origin and retain the custom request header.
No server credentials belong in app documents. Namespace separation is a data
organization boundary for the same local user, not tenant authorization.

Python `DatabaseClient(namespace, transport)` and Rust
`database::DatabaseClient::new(namespace, transport)` accept a host JSON callback.
Rust also provides `database::local_http("127.0.0.1:8000", command)` for the suite
local HTTP endpoint. The callback owns remote TLS/authentication and tool policy.
Neither SDK silently starts a database service or a model request.

## Coding agent, VS Code and MCP

Python Runtime exposes `database_query` (`get`, `search`, `traverse`, `edges`, `health`)
and `database_write` (`put`, `delete`, `link`, `unlink`). Writes require session edit
permission. Namespace is fixed to a hash of the absolute workspace path, so the
model cannot select another workspace. Standalone Python uses
`.suite-agent/database.sqlite3`; relay agents share the relay SuiteDB store.
These tools are discovered through runtime health by the browser coding agent
and exposed through the existing MCP stdio and Streamable HTTP routes. MCP HTTP
sessions remain read-only. Existing MCP negotiates through version 2025-11-25;
This legacy route remains separate from the modern database endpoint.

The native Rust coding runtime and VS Code native worker expose the same two
tools. Start the local relay, set `SUITEDB_ADDRESS=127.0.0.1:8000` in the editor's
launch environment and restart the editor. No implicit external connection occurs;
without the variable the tool returns a configuration error. Literal loopback
addresses only; maximum request 1 MiB, response 64 MiB and socket timeouts apply.
A worker binary must be rebuilt using the extension's normal build procedure to
include new native tools. Source support alone is not installed-editor evidence.

## JSON contract and operation limits

POST a JSON object with `op`, `namespace` and operation arguments, with
`Content-Type: application/json` and `X-Architex-Request: 1`.

| Operation | Arguments | Result |
| --- | --- | --- |
| `put` | `id`, `properties` object, optional `vector`, `expectedRevision` | `id`, `revision` |
| `get` | `id` | `document` or null |
| `delete` | `id`, optional `expectedRevision` | `deleted` |
| `search` | `vector`, `limit` 1..100 | `matches` with cosine scores |
| `link` | `source`, `target`, `label`, optional `properties` | `linked` |
| `edges` | optional `source`, `target`, `label`, `after: [source,target,label]`, `limit` 1..1000 | `edges` with properties, `nextCursor` or null |
| `unlink` | `source`, `target`, `label` | `unlinked` boolean |
| `traverse` | `id`, `depth` 0..8, `limit` 1..1000, optional `label` | `ids`, `truncated` |
| `batch` | `commands`: 1..100 put/delete/link/unlink commands each with namespace | atomic `results` |
| `health` | none | service, version and search mode |

Vectors require 1..4096 finite numbers and nonzero norm, with one dimension per
namespace. Properties are limited to 256 KiB (edge properties 16 KiB), names to
256 characters, namespaces to 10000 documents and 50000 edges. IDs sort ties
lexically. `put` replaces properties/vector; omitting a vector clears it. Edges
survive updates and cascade on deletion. Traversal follows outgoing edges only;
`truncated` reports result-limit truncation, while `depth` is an explicit horizon.
`expectedRevision: 0` requires absence; other revisions require the current
record. Revision numbers survive deletion/recreation to reject stale writes.
HTTP returns 400 validation, 403 origin/header denial, 409 conflict, 503 temporary
storage failure or 500 persistent storage failure. Batch conflicts roll back all
commands. No automatic retry of uncertain writes is performed.

## Operations and qualification

The deployment target is a local desktop/server using HTTP JSON and MCP. A
minimal private deployment is:

```sh
mkdir -p "$HOME/.local/share/tlal-relay"
chmod 700 "$HOME/.local/share/tlal-relay"
python3 -m server --bind 127.0.0.1 --port 8000 \
  --config "$HOME/.local/share/tlal-relay/providers.json" --skills-offline
```

Open the apps at `http://127.0.0.1:8000/`. For the native coding agent, launch
VS Code with `SUITEDB_ADDRESS=127.0.0.1:8000 code .`. The service must remain
running for native database tools. The database needs no model/API key; vectors
are supplied by the caller, so embedding generation is a separate host choice.
The loopback boundary trusts this OS user, including other local processes.
Use the authenticated ASGI host below when that trust model does not apply.

Use a private local filesystem directory, not a network filesystem. SQLite WAL
with `synchronous=FULL` supplies commit durability under SQLite's filesystem
assumptions. Back up with `Database.backup(new_path)` rather than copying the live
main file: WAL may contain committed data. Restore only with the service stopped,
using a verified backup in a new directory; check representative document/vector/
graph queries before switching configuration. Retain the previous directory for
rollback. Backups contain the same private data as the database.

Operator checks and consistent backups are available without writing a script:

```sh
python3 -m codingagentlib.python.database --database /private/data.sqlite3 check
python3 -m codingagentlib.python.database --database /private/data.sqlite3 backup /private/backup.sqlite3
```

The source must exist and the backup destination must be new. Checks report
physical integrity, foreign-key integrity and document/edge counts without
printing stored contents. These are operator commands, not agent tools.
Startup and operator open validate table columns, primary keys and cascading
foreign keys before accepting an existing store. Startup initializes only empty
version-zero files; an unrelated SQLite database or incomplete SuiteDB schema
is rejected without changing its contents or journal mode. Initialization is
transactional, and compatible version-one stores reopen without a data migration.

For multi-user/remote deployment, a host must supply authentication, per-principal
namespace authorization, TLS termination, request/concurrency limits, monitoring,
and deployment-specific restore/load qualification. The built-in HTTP boundary is
for the existing trusted localhost suite model. No PostgreSQL wire, Bolt/Cypher,
SPARQL, GraphQL, HTTP/2 or HTTP/3 interoperability is claimed.

## Stateless MCP 2026-07-28

`POST /api/database/mcp` is a dedicated read-only database endpoint following the
[MCP 2026-07-28 transport](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/transports/streamable-http.mdx).
It supports `server/discover`, `tools/list` and `tools/call`, JSON responses,
`resultType`, cache hints and server identity metadata. It advertises only
`database_query`; write tools are never available through this endpoint.
No initialize handshake, sessions, GET streams or subscriptions are advertised.

In addition to the suite request header, send `Accept: application/json,
text/event-stream`, `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method` matching the
JSON-RPC method and `Mcp-Name: database_query` for tool calls. Each request's
`params._meta` must contain `io.modelcontextprotocol/protocolVersion` and
`io.modelcontextprotocol/clientCapabilities` (an object, often `{}`). Version
mismatch returns `-32022`; HTTP metadata mismatch returns `-32020`.

An explicit stdio database service is also available:

```sh
python3 -m codingagentlib.python.database_mcp --database /private/data.sqlite3
# Add --allow-writes only when this host is authorized to modify the store.
```

It uses the same stateless per-request metadata. It never executes stored data.
Independent external MCP client interoperability remains a separate qualification
from the deterministic protocol tests.

## Reproduce the integration checks

```sh
python3 -m unittest codingagentlib.test_database server.database_api_test
node codingagentlib/javascript/database-test.cjs
python3 scripts/benchmark-database.py
# Requires Playwright or playwright-core and an installed Chrome/Chromium:
CHROMIUM_PATH=/usr/bin/google-chrome node scripts/verify-database-browser.cjs --report /tmp/database-browser.json
# Build the native worker before the Worker bridge test:
cargo build --locked --manifest-path codingagentlib/rust/Cargo.toml --bin codingagent-worker
node --test codingagentlib/vscode/test/database.test.cjs
# Real editor host, using the rebuilt bundled release worker:
CODINGAGENT_HOST_TEST_MODULE=database-editor-host.cjs VSCODE_EXECUTABLE=/path/to/code node codingagentlib/vscode/scripts/test-editor-host.cjs
```

The browser check uses a disposable local relay and every app in the live registry.
It exercises the database client and API; it is not a full editor-format or visual
qualification. The benchmark reports one sample and never enforces timing claims.
The dedicated editor-host check covers activation/discovery/permission enforcement;
the separate Worker bridge test covers actual HTTP vector/graph storage.

## Authenticated shared-server deployment

`codingagentlib.python.database_asgi.DatabaseASGI` is a separate optional ASGI
application for a production ASGI server. The desktop relay stays loopback-only
for database access. The ASGI application requires HTTPS in its trusted server
scope, the exact configured Host, and a host-owned async OAuth token verifier:

```python
from codingagentlib.python.database import Database
from codingagentlib.python.database_asgi import DatabaseASGI, DatabasePrincipal

async def verify_token(token, resource):
    # Integrate your authorization server's maintained verifier here. Validate
    # signature/introspection, issuer, intended resource audience, expiry and
    # revocation. Never derive grants from unverified claims or request headers.
    identity = await deployment_verifier.verify(token, audience=resource)
    if identity is None:
        return None
    grants = await deployment_permissions.for_subject(identity.subject)
    return DatabasePrincipal(identity.subject, frozenset(grants.read_namespaces),
                             frozenset(grants.write_namespaces))

app = DatabaseASGI(Database('/private/suitedb/data.sqlite3'),
    resource='https://db.example.com',
    authorization_servers=['https://identity.example.com'],
    verify_token=verify_token)
```

`deployment_verifier` and `deployment_permissions` above are host services, not
bundled functions. Authentication has no permissive fallback. A failed or throwing
verifier produces 401. Invalid namespace permissions produce 403 for JSON calls;
MCP tool calls return a tool error without data. Writes imply read permission for
that exact namespace. Atomic batches preflight every namespace before execution.
HTTP MCP exposes query tools only. Namespace grants do not grant agent file edits
or commands; the caller must also retain its agent tool policy.

Install/configure a supported production ASGI server separately. For a module
named `database_host.py` containing `app`, the tested Uvicorn invocation is:

```sh
python3 -m uvicorn database_host:app --host 127.0.0.1 --port 8443 \
  --ssl-certfile /private/server-chain.pem --ssl-keyfile /private/server-key.pem \
  --no-proxy-headers --limit-concurrency 32
```

Use a certificate valid for the configured public resource and require client CA
verification. If TLS terminates at an ingress, restrict ASGI access to that ingress
and configure forwarded-header trust for only its exact addresses. Never trust
publicly supplied `X-Forwarded-*` or identity headers. Limit connections, header
sizes and request rates at the server/ingress. Application admission is eight
active requests per process by default, with 1 MiB bodies and ten-second verifier/
body deadlines; storage operations retain SQLite's bounded lock timeout. An
in-flight write can commit after client cancellation; reread its revision before
retrying. No automatic replay occurs. Monitor 401/403/409/503 rates and latency at
the ingress without logging bearer tokens or request bodies.

`GET /.well-known/oauth-protected-resource` publishes the configured resource and
authorization servers. Bearer challenges point to that metadata. Token issuance,
client registration and OAuth login remain with the authorization server. JavaScript,
Python and Rust SDKs use their injected JSON transport to attach approved bearer
credentials over verified HTTPS. Keep credentials in the host, outside app documents
and model requests. The native editor's built-in loopback transport remains local;
a remote HTTP client does not silently change that worker policy.

Reproduce the boundary checks with:

```sh
python3 -m unittest codingagentlib.test_database_asgi
python3 scripts/verify-database-deployment.py  # installed uvicorn and openssl
```

The second check starts a disposable TLS listener with deterministic test identities.
It does not qualify an external OAuth server, public ingress, load/SLOs or high
availability. The storage limits and single-node exact-search scope still apply.

### Built-in OAuth introspection verifier

For an issuer supporting RFC 7662 with client-secret Basic authentication, use
the bundled adapter instead of implementing `verify_token` yourself:

```python
import os
from codingagentlib.python.database_oauth import IntrospectionVerifier

verify_token = IntrospectionVerifier(
    endpoint='https://identity.example.com/oauth/introspect',
    issuer='https://identity.example.com',
    client_id='suitedb-resource-server',
    client_secret=os.environ['SUITEDB_INTROSPECTION_SECRET'],
    scope_grants={
        'notes:read': {'read': ['team-notes']},
        'notes:write': {'write': ['team-notes']},
    })
# Pass verify_token to DatabaseASGI in the host example above.
```

Register this resource server's introspection client with the issuer and retain
its secret in host secret storage. The issuer must include `active`, `iss`, `aud`,
`sub` and `exp` in its introspection JSON. The adapter checks exact issuer,
intended resource audience, expiry and optional `nbf`, then maps space-delimited
scopes through the host grant map. Unknown scopes grant nothing. Tokens cannot
choose their own namespaces. This profile is intentionally stricter than RFC
7662's optional-claim baseline and must be configured with an issuer returning
those claims.

Requests use verified HTTPS POST with client authentication and a three-second
socket timeout. The adapter rejects redirects, oversized/non-JSON responses and
unverified TLS contexts. Environment HTTP proxies are not used. Authentication
failures deny access without exposing issuer errors or secrets to callers. There
is no token cache, so every request checks current active/revoked state. The
adapter does not implement an authorization server, token issuance, JWT signature
verification, login UI or dynamic client registration. Other issuer authentication
methods require the host verifier interface.

The TLS deployment drill also exercises the actual introspection adapter against
a disposable RFC 7662 fixture, including wrong issuer/audience, expiration,
revocation, redirects, invalid client credentials and untrusted certificates.
An external identity provider still requires its own integration qualification.

### Configuration-based host factory

A production host can use the built-in factory without writing Python glue.
Create a private `suitedb-host.json` containing host-owned settings:

```json
{
  "database": "/private/suitedb/data.sqlite3",
  "resource": "https://db.example.com",
  "issuer": "https://identity.example.com",
  "introspectionEndpoint": "https://identity.example.com/oauth/introspect",
  "clientId": "suitedb-resource-server",
  "scopeGrants": {
    "notes:read": {"read": ["team-notes"]},
    "notes:write": {"write": ["team-notes"]}
  },
  "maxRequests": 8,
  "bodyTimeout": 10
}
```

Set `SUITEDB_CONFIG` to that file and supply `SUITEDB_INTROSPECTION_SECRET` through
host secret management. Optional `caFile` selects a private issuer CA; certificate
and hostname checks remain mandatory. Unknown fields, missing credentials and
invalid service/auth configuration fail before storage initialization.

```sh
python3 -m uvicorn codingagentlib.python.database_host:create_app --factory \
  --host 127.0.0.1 --port 8443 --no-proxy-headers --limit-concurrency 32 \
  --ssl-certfile /private/server-chain.pem --ssl-keyfile /private/server-key.pem
```

The isolated `codingagentmemory` package also includes this factory and verifier;
use `codingagentmemory.database_host:create_app` for that package. No listener
starts on import. Service lifecycle, certificate renewal, issuer credentials,
filesystem permissions, monitoring and backup retention remain operator settings.

An independent OAuthLib protocol-engine drill is available when OAuthLib and
Uvicorn are installed:

```sh
python3 scripts/verify-database-deployment.py --oauthlib
python3 scripts/benchmark-database.py --documents 10000 --dimensions 128 --searches 20
```

The first command uses actual client-credentials issuance, introspection and
revocation endpoints from OAuthLib over verified TLS, through the configured
factory. It records the installed implementation version. Its in-memory validator
hooks are test-only; it is not a public identity-provider deployment. The second
measures the full namespace capacity, graph ingestion, concurrent writers and
backup/reopen checks. Measurements are environment-specific and impose no SLO.
Operator `check`/`backup` commands require an initialized SuiteDB schema and never
initialize unrelated SQLite files. Removing a live source produces a storage error
instead of silently creating an empty replacement.

### Independent MCP and installed-editor checks

The official SDK peer check uses the repository-pinned
`@modelcontextprotocol/client` 2.5.0 and pins protocol 2026-07-28 for real
stdio and HTTP connections. After installing the `mcp-server/interop-test/`
package dependencies, run it from the repository root:

```sh
npm ci --prefix mcp-server/interop-test --ignore-scripts --no-audit --no-fund
NODE_PATH=mcp-server/interop-test/node_modules \
DATABASE_MCP_INTEROP_REPORT=specs/evidence/database-mcp-interop-qualification-2026-12-11.json \
node scripts/verify-database-mcp.cjs
```

It validates discovery, typed query tools, vector/graph results, tool errors,
write denial and automatic per-request metadata. The JSON report binds the
source files, official-client version, transports, protocol coverage and
limitations. Stdio notifications produce no response and never dispatch
request-only write operations. The HTTP endpoint rejects unsupported
notifications with an error status and no response ID.

To exercise exact installed artifact files in a disposable editor test profile:

```sh
CODINGAGENT_TEST_VSIX=/path/to/rabbithole.vsix \
  CODINGAGENT_HOST_TEST_MODULE=database-editor-host.cjs \
  VSCODE_EXECUTABLE=/path/to/code \
  node codingagentlib/vscode/scripts/test-editor-host.cjs
```

The runner installs into a temporary extensions directory, then loads those files
through VS Code's extension test-host development entry point. It records the
VSIX digest and uses its installed Worker/Controller modules. This is distinct
from exercising every ordinary editor UI interaction. Optional
`CODINGAGENT_VSCODE_CLI` selects the editor CLI when it is not beside the supplied
Electron executable. The user's normal editor profile is untouched.


### Relationship inspection and removal

```js
const page = await db.edges({source: 'a', limit: 20});
for (const edge of page.edges) console.log(edge.target, edge.label, edge.properties);
if (page.nextCursor) await db.edges({source: 'a', limit: 20, after: page.nextCursor});
await db.unlink('a', 'b', 'uses');
```

Python and Rust injected clients use `command('edges', ...)` and
`command('unlink', ...)` with the same JSON arguments. Native/browser agent
`database_query` permits edges and `database_write` permits unlink only with edit
permission. Read-only HTTP MCP exposes edge queries, never unlink. ASGI grants
use the same exact namespace read/write ceiling. Unlink is idempotent and can be
included in atomic write batches. Node records survive relationship removal.

Edge pages sort by source, target and label. Cursors are the last returned tuple;
reuse the same filters on the next page. Each page is a separate live transaction,
not a pinned multi-page snapshot: concurrent insertions before the cursor can be
missed and concurrent removals can shorten later pages. Link/unlink have no edge
compare-and-swap revision; document `expectedRevision` does not protect edge
mutations. Supplying document `expectedRevision` to link/unlink is rejected.
Coordinate conflicting relationship edits at the host when needed.


Native loopback HTTP responses are bounded at 64 MiB, allowing a valid 100-hit
search containing maximum-sized document properties and 4096-dimensional vectors.
Use smaller search/page limits when a host or MCP client has a lower frame budget;
MCP text plus structured content duplicates the JSON payload. The native request
cap remains 1 MiB. These limits bound transport memory, not model context size or
promised response latency.
