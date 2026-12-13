---
name: sdk-integration-docs
description: Maintain Coding Agent SDK integration guidance, examples, dependencies, and source indexes when APIs, protocols, exports, runtime requirements, or integration behavior change.
---

# SDK Integration Documentation

Use this skill when a `codingagentlib/` change affects a public API, protocol,
export, runtime requirement, supported integration, or its documentation and
examples.

## Workflow

1. Read [the SDK HOWTO](../../../codingagentlib/README.md#howto) and choose the
   relevant browser, Node, Python, Rust, worker, or editor integration. Read
   only the detailed references linked from that case that apply to the change.
   For app integrations, inspect the app registry in
   [`shared-suite/apps.js`](../../../shared-suite/apps.js), the app's current
   entry point and the relevant maintained specs. The former app requirements
   map was removed; `specs/APP-FORMAT-MATRIX.md` is archival, not current
   requirements. For book examples, start at
   [the Coding Agent book](../../../docs/coding-agent-book/README.md) and update
   the relevant chapter when its behavior changes.
2. Check documentation claims against the implementation, package metadata,
   and existing runnable examples. Distinguish required dependencies from
   optional ones, and public entry points from implementation details. Do not
   infer feature parity across JavaScript, Python, Rust, browser, worker, or
   editor hosts from a shared feature name.
3. Keep runtime boundaries explicit: standalone browser scripts expose globals;
   CommonJS modules need Node or a browser bundle; filesystem and process access
   belong to host runtimes. A model callback supplies model behavior and does
   not itself grant filesystem, command, or network access.
4. When behavior or integration choices change, update the matching HOWTO case,
   its dependency requirements and example, and the complete source-file index
   in `codingagentlib/README.md`. Keep the related README or integration
   reference current. Update generated contracts from their canonical source
   with the documented generator; do not edit generated copies independently.
5. Validate documentation changes with:

   ```sh
   python3 codingagentlib/scripts/check_docs_index.py
   ```

   If contract sources or generated contract files changed, also run the
   generator's documented `--check` command. Report commands and observed
   results accurately; a documented example is not evidence that it was run.

## Handoff

Summarize the integration paths and documentation surfaces updated, the
verification actually performed, and any documentation or runtime behavior
that remains unresolved.
