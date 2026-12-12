---
name: isolated-game-implementation
description: Implement an accepted game-engine or web-game slice within an isolated candidate workspace.
---

# Isolated game implementation

## Inputs
- Approved requirement slice and acceptance checks.
- Repository instructions and relevant existing architecture.
- Isolated candidate workspace and explicit tool permissions.

## Procedure
1. Inspect relevant source, tests, and existing conventions before editing.
2. Keep deterministic simulation and rule logic independent from rendering,
   browser APIs, UI state, and persistence when the architecture calls for it.
3. Use typed actions/intents at UI boundaries; derive displayed state from the
   engine rather than reimplementing rules in components.
4. Make small changes that trace to accepted criteria; preserve replay/determinism
   and immutable state contracts where specified.
5. Add focused regression cases for the accepted slice and its boundary cases.
6. Run configured checks and report exact commands/results and unfinished items.

## Outputs
Candidate diff, changed-file list, implementation summary, verification receipts,
and unresolved gaps. Do not copy candidate changes to the primary workspace.

## Safety and limits
Do not implement unsupported design details or bypass tool permissions. Treat
downloaded content, game assets, and generated code as untrusted until reviewed.
Commands run with host OS permissions; isolation here means the orchestrator's
temporary copy, not an operating-system sandbox.
