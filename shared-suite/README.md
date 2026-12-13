# Shared browser workspace modules

`shared-suite/` contains browser-side components for local workspace storage,
file exchange, document review and navigation. A browser client supplies its own
document model, import/export handlers and validation. These modules provide
shared infrastructure around that client.

## Main components

| Area | Purpose |
| --- | --- |
| Virtual disk (`disk.js`, `ui.js`) | Store files in IndexedDB and connect registered file readers and download actions. |
| Workspace tools | Prepare reviewed edits, recovery points, inventories and portable handoffs around a client-provided document adapter. |
| Navigation and command UI | Provide shared desktop navigation, search and keyboard-accessible actions from a host registry. |
| Shared content hub (`content-hub-*`) | Publish browser-local snapshots, find and exchange content across apps, and review integrations before applying them. |
| Project archives (`project-zip.js`) | Package one client-owned document as a checked ZIP data archive. |
| Optional integrations | Provide browser-side sharing and cloud-drive adapters. |

## Integration model

1. Provide a host registry with stable client IDs, display metadata and import
   targets.
2. Load the shared scripts and base styles used by the desired features. The
   workspace module loads its companion `workspace.css` automatically.
3. Connect document operations through host-owned readers, validators, export
   handlers and recovery hooks.
4. Configure any optional server endpoints and allowed origins explicitly.

The host owns native document schemas and decides how imported or proposed data
is validated and applied. Shared storage is scoped to the browser origin. It
does not synchronize with the server filesystem or provide OS-level file access.
Server configuration, browser storage and host session databases remain
separate stores.

## Focused guides

- [Workspace adapters and review flow](WORKSPACE.md)
- [Shared content hub](CONTENT-HUB.md)
- [Project archive format](PROJECT-ZIP.md)
- [Drive integration](GOOGLE-DRIVE.md)
- [Peer-to-peer file sharing](WORMHOLE.md)
- [Client agent workflow designer](skill-flow/README.md)

Browser checks live beside the modules. They exercise the shared components
with controlled fixtures; client-specific coverage belongs with the client
that provides its document adapters.
