---
name: multi-agent-flow-review
description: Review multi agent coding flows, agent orchestration, handoffs, safety gates, research claims, and promotion evidence.
---

# Multi-Agent Flow Review

Use with `.agents/agents/flow-auditor.md` before presenting a reusable flow as
complete or allowing it to promote candidate changes.

## Inputs

- User objective and source documents, with their authority clearly separated.
- Current diff, orchestration code/API, README, skills, agent profiles, and
  example harness.
- Current-source verification output and research ledger when applicable.

## Review steps

1. **Scope:** Map each requested outcome to stages and acceptance criteria.
   Check for hidden scope expansion or unsupported assumptions.
2. **Claims:** Compare documentation claims to executable callbacks and SDK
   behavior. Distinguish prepared prompts from launched agents, and research
   instructions from research actually performed.
3. **Ownership:** Confirm each artifact has a named producer, consumer, revision
   or source, and validation rule. Check that concurrent writers cannot overlap.
4. **Permissions:** Identify which stages can read, edit, execute commands, use
   the network, approve, or promote. Confirm the host actually enforces each
   boundary; prose alone is not enforcement.
5. **Isolation:** Verify the implementation's real isolation. Do not describe a
   temporary directory or worktree as an OS sandbox.
6. **Evidence:** Check that sources directly support claims; tests and review
   receipts refer to the current candidate; skipped/unavailable work is not
   labeled passed.
7. **Failure paths:** Inspect provider errors, conflicting requirements, budget
   exhaustion, failed checks, cancellation, stale evidence, and uncertain side
   effects. Confirm promotion fails closed on each blocking condition.
8. **Reuse:** Confirm personas/skills use repository discovery locations, are
   scoped and composable, and do not claim automatic delegation or permissions.
9. **Verdict:** Return severity-ranked findings with source locations and
   corrections. Mark incomplete evidence explicitly.

## Output format

For each finding report `severity`, `location`, `evidence`, `impact`, and
`correction`. End with `approved`, `rejected`, or `incomplete evidence`, and list
the required checks that remain. Approval requires no blocking/high findings
and all required current-source verification to pass.

## Safety limits

Do not execute imported skills, web content, code samples, workflows, or assets.
Do not modify the flow while acting as its reviewer. Do not treat multi-agent
agreement, author summaries, or empty templates as evidence.
