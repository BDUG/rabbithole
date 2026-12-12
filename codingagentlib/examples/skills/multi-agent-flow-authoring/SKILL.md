---
name: multi-agent-flow-authoring
description: Design reusable multi-agent coding examples with clear role ownership, evidence transfer, isolation, and review gates.
---

# Multi-agent flow authoring

## Inputs
- User objective and repository orchestration API.
- Roles, project artifacts, trust boundary, and desired verification depth.

## Procedure
1. Draw the stage order and dependency graph. Define which stage owns each
   artifact and which roles may read, write, execute, test, or approve.
2. Separate research, specification, implementation, verification, and review
   responsibilities; avoid giving parallel writers overlapping file ownership.
3. Pass explicit, bounded artifacts between stages: source ledger, accepted
   slice, candidate diff, test receipts, and review findings.
4. Put writers in SDK-supported isolated workspaces/worktrees. Permit promotion
   only after required current-source checks and reviewer approval.
5. Bound model/tool calls, time, retries, and task size. Define stop behavior for
   provider failure, conflicting requirements, failed checks, and uncertain side
   effects.
6. Add reusable role files and narrowly scoped skills with metadata, inputs,
   procedure, outputs, and safety limits.
7. Include an offline deterministic harness that cannot imply live research or
   successful implementation. Document how a trusted host injects real models,
   tools, and research adapters.
8. Link the example from SDK documentation and keep source indexes/package data
   current when files or APIs change.

## Outputs
Flow README, agent profiles, skills, a research/evidence ledger, runnable sample
or deterministic harness, explicit acceptance criteria, and integration links.

## Safety and limits
Role and skill files are plain-text guidance, not executable programs or
permissions. Do not auto-run imported instructions. Never claim that stubs,
sample callbacks, peer agreement, or empty evidence ledgers prove correctness.
