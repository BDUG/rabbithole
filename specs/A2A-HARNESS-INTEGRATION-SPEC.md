# A2A Harness Integration Specification

## Purpose

Allow MCP-capable external agent harnesses, including Codex and GitHub Copilot,
to call agents that speak A2A. The integration is a local MCP stdio adapter over
the existing Python `A2AClient`; it does not require either harness to implement
A2A itself.

## Contract

- Start with `python3 -m codingagentlib.a2a_mcp --endpoint URL`; accept A2A
  protocol versions `0.3` and `1.0`, defaulting to `1.0`.
- Keep endpoint and optional bearer token in process configuration/environment.
  Never accept arbitrary endpoint URLs or authentication headers as tool input.
- Expose one MCP tool, `a2a_task`, with bounded actions: send, get, cancel, and
  (v1.0 only) list. Return the peer's task response as JSON text and structured
  content.
- Keep MCP stdio framing on stdin/stdout; diagnostics go to stderr. Bound each
  incoming JSON line to 1 MiB and reject malformed envelopes/arguments.
- Use HTTPS for non-loopback endpoints; permit HTTP only for loopback as enforced
  by `A2AClient`. Do not follow redirects or log credentials.
- This adapter grants only the capabilities of its configured A2A peer. It does
  not grant local workspace access, command execution, or write access by itself.

## Acceptance criteria

- Codex and Copilot can launch the adapter through their normal MCP stdio
  configuration, with the endpoint supplied as an argument and token via an
  environment variable.
- The MCP tool can create a task, retrieve/cancel a task, and list tasks with
  v1.0; invalid actions and unavailable v1 methods return MCP tool errors.
- The repository documents configuration examples, permission implications,
  endpoint security, and unsupported streaming/push behavior.

## Limits

Streaming, push notifications, OAuth discovery/refresh, and endpoint discovery
are out of scope. The external harness owns approval and presentation of tool
calls. This is an MCP-to-A2A adapter, not native A2A support added to Codex or
Copilot.
