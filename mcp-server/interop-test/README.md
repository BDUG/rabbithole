# Independent protocol interoperability checks

This test-only package uses pinned, independently maintained protocol SDKs:

- `@modelcontextprotocol/client` 2.5.0 to launch both Rust MCP servers over
  stdio. It verifies negotiation at `2025-11-25`, tool discovery and expected
  preflight errors for invalid provider inputs; no provider credentials or
  external API calls are needed.
- The same official MCP client against the production relay's Streamable HTTP
  endpoint. It covers session negotiation, read-only tool use, same-origin
  authorization, protocol-version header enforcement on later POST/DELETE
  requests, progress-token callbacks over the originating POST SSE response,
  malformed JSON, unknown sessions, explicit session DELETE and opening a
  session-bound server event stream.
- `@agentclientprotocol/sdk` 2.14.0 as an ACP client against both production
  JavaScript and Python adapters over stdio. It checks session creation,
  prompts, streamed updates, unknown sessions, cancellation and a subsequent
  turn.
- Python `a2a-sdk` 1.4.1 as an A2A peer against the production Python server
  and client over loopback HTTP JSON-RPC. It checks Agent Card/task validation,
  authentication, malformed parameters and terminal cancellation handling.
- Official TypeScript `@a2a-js/sdk` 1.3.0 against the production A2A v1.0
  endpoint over HTTP JSON-RPC, including Agent Card capability flags,
  server-assigned task IDs, unknown task and mismatched context rejection,
  same-origin authorization and unsupported-streaming rejection.
- The repository-pinned MCP client 2.5.0 also qualifies the stateless SuiteDB
  endpoint at MCP 2026-07-28 over stdio and loopback HTTP through
  `scripts/verify-database-mcp.cjs`.

From the repository root on Linux:

```sh
cargo build --locked --manifest-path mcp-server/Cargo.toml --workspace --bins
cd mcp-server/interop-test
npm ci --ignore-scripts
python3 -m pip install -r test/requirements.txt
TRACKER_MCP_BINARY=../target/debug/tracker-mcp-server \
CODE_HOSTING_MCP_BINARY=../target/debug/service-mcp-server \
MCP_INTEROP_REPORT=../../artifacts/mcp-interop-report.json \
MCP_HTTP_INTEROP_REPORT=../../artifacts/mcp-http-interop-report.json \
ACP_INTEROP_REPORT=../../artifacts/acp-interop-report.json \
A2A_V1_INTEROP_REPORT=../../artifacts/a2a-v1-interop-report.json \
npm test
A2A_INTEROP_REPORT=../../artifacts/a2a-interop-report.json python3 test/a2a_interop.py
cd ../..
NODE_PATH=mcp-server/interop-test/node_modules \
DATABASE_MCP_INTEROP_REPORT=artifacts/database-mcp-interop-report.json \
node scripts/verify-database-mcp.cjs
```

The report variables retain machine-readable evidence with source digests,
tool and runtime versions, protocol coverage and limitations. CI uploads these
reports as artifacts.

The MCP checks cover loopback HTTP with same-origin authorization, negotiated
protocol-version enforcement, GET stream origin checks and SSE `Accept`
negotiation, request-scoped progress callbacks, malformed JSON-RPC rejection,
replayed request IDs, cancellation notification handling, a session-bound GET
stream and a fresh session after reconnect. Python server tests additionally
cover cancellation of an active tool call and delivery of an unrelated server
notification through the GET stream. That GET event publisher still has no
independent production background source. These tests do not qualify public
OAuth, cross-platform hosting or remote CI.
A2A streaming or push notifications are unsupported. Live provider APIs and
remote CI also remain open. The broader release criteria are in
[`../../specs/RELEASE-QUALIFICATION-SPEC.md`](../../specs/RELEASE-QUALIFICATION-SPEC.md).
