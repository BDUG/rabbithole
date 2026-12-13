# Shared browser chat

`shared-ai/` provides a browser chat panel for clients that want model-backed
questions and reviewed document proposals. It sends structured requests through
the local relay. The browser client owns its document schema, validation and
update path.

## Client adapter

The chat panel uses `window.SuiteAgentAdapter`, provided by the host integration.
The adapter supplies a stable client name, a document snapshot, the proposal
schema and instructions, validation, application and restoration hooks. It can
also provide selection context, busy-state checks, chat modes and relay
configuration. The shared panel does not grant filesystem or command access.
When loaded as an external script, the panel loads its companion chat, media,
and input-conversion stylesheets from the same directory.

The request includes the current snapshot, schema, selected context and unique
request and document identifiers. A proposal is a complete replacement for the
supported document shape. The panel validates it, shows a review and applies it
through the adapter only after explicit approval. Questions can return without a
proposal. Stale identifiers and invalid documents are rejected.

## Relay and data flow

Start the local server with `python3 server/server.py`, configure a provider in
the relay's `/relay` page, and allow the browser client's exact origin. Same
origin serving keeps relay setup simple. Provider credentials belong to server
configuration; the browser stores only the relay address. A host-provided relay
takes precedence. When no host relay is available and browser storage cannot be
read, the current page origin is selected with a warning to verify it before
sending. Relay changes can still apply to the current app, but may not be shared
with other apps. Conversation state and attachments stay in the page session
unless the user downloads an export.

The message field uses Enter for a new line and Ctrl+Enter or Command+Enter to
send; the composer displays this shortcut beside the input. The model response
is untrusted data. The client adapter's validation and the review step control
document changes. The chat does not execute commands, workflows, formulas or
scripts. A model callback does not give the browser filesystem or process access.

## Related guides

- [Multimodal references and results](MULTIMODAL.md)
- [Large request and response paging](PAGING.md)
- [Input style conversion](INPUT-STE.md)
- [Browser coding-agent UI](../shared-agent/README.md)

The browser and protocol checks beside this module use controlled fixtures.
Run the relevant `shared-ai/*test.cjs` scripts with the repository's browser
test setup to check the chat contract and its individual features.
