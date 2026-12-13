# Workspace adapters and review flow

The workspace utilities add shared editing and inspection controls around a
browser client's own document model. The client remains responsible for its
schema, import readers, and persistence format.

## Adapter responsibilities

Load the shared suite base styles along with `workspace.js`. The workspace
module loads its companion `workspace.css` relative to the script URL.

A client integration supplies the operations needed by the enabled tools:

- Read the current document and identify its stable client and document IDs.
- Validate a proposed document with the native schema and normalization rules.
- Apply an accepted result through the client’s normal update path.
- Save and restore recovery points using client-owned document data.
- Export and import portable data through explicit readers and destinations.

The shared review layer compares a captured document with a proposed result,
checks that the source has not changed, validates the selected result and asks
the user to approve it before application. A stale or invalid result remains
unapplied. Recovery uses the browser client's storage adapter; it is separate
from the shared virtual disk.

## Capability groups

The shared code contains reusable tools for:

- Search, reviewed replacement and batches of explicit actions.
- Recovery points, saved-version comparison and portable project archives.
- Read-only inventories, preflight findings and offline review reports.
- Reusable templates, task notes, worklists and cross-document references.
- Keyboard navigation and command discovery.

Each integration can enable only the features it supports. Tool availability
does not imply that every document format has the same fields or operations.
Advisory findings are reference data; they are not proof of correctness and are
never executed as instructions.

## Verification

Core behavior has unit checks such as `node shared-suite/capabilities-test.cjs`.
Browser checks use controlled fixtures and a running local server, for example:

```sh
BASE_URL=http://127.0.0.1:8000 node shared-suite/capabilities-browser-test.cjs
```

These checks cover the shared review and adapter contracts. A host should also
verify its own schema, import/export paths, recovery behavior and UI wiring.
