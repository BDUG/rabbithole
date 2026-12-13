---
name: configmanager-maintenance
description: Maintain ConfigManager discovery, archive ownership, bridges, and source inventory when configuration, credentials, settings, or persistence paths change.
---

# ConfigManager Maintenance

Use this skill whenever a change adds, removes, or changes a setting, API key,
environment variable, persistence path, configuration schema, or configuration
exchange surface.

## Workflow

1. Read `specs/CONFIGMANAGER-SPEC.md`, `scripts/configmanager-inventory.json`,
   and the owning implementation before changing persistence. For environment
   values and server-owned paths, inspect the server settings loader and the
   relevant CLI or launch scripts. For VS Code state, inspect the extension
   SecretStorage/memento bridge. For browser state, inspect the browser bridge.
2. Record the actual owner of every new value: file, environment variable,
   editor SecretStorage/memento, browser storage, or runtime-only state. Check
   whether it contains credentials and whether it is configuration or runtime
   data. Do not copy secrets into profile files, reports, logs, arguments, or
   unprotected temporary files.
3. Keep `configmanager.sh` as the trusted inert-data entry point. Align the
   inventory's automatic/default/custom-path discovery with the real owners.
   Archive import must validate paths, types, sizes, hashes, and conflicts
   before mutation; imported commands, programs, services, scripts, skills,
   workflows, and profiles remain data and are never executed by collect,
   inspect, restore, or an archive bridge.
4. Keep browser and editor bridges aligned with the inventory and their
   explicit user-selected origins/profiles. Use existing generic storage
   bridges when they already cover the new value; add a dedicated mapping only
   when the implementation has a distinct owner that generic capture cannot
   cover. Restore credentials only through the owning secure bridge.
5. Before refreshing `sourceDigests`, review the changed persistence source
   files and confirm the inventory still covers every actual configuration
   owner. Update the inventory's `maintenanceReview` with a concise, factual
   summary of what was inspected, the owners and archive coverage, and any new
   tests or limitations. Do not refresh signatures to conceal an unexplained
   source change.
6. Preserve or add focused disposable tests for discovery, private permissions,
   archive roundtrips, rollback, bridge behavior, and credential redaction as
   applicable. Run `node scripts/verify-configmanager.cjs` when verification is
   authorized, and report only commands and outcomes actually observed.

## Handoff

Summarize the persistence owners and archive/bridge coverage changed, the
security properties retained, the verification actually performed, and any
unresolved runtime or deployment qualification.
