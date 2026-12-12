# Corsair HD multi-agent game development flow

This example applies the supplied Corsair HD description as untrusted project
input. The scope is a phased coding workflow, not implementation of the whole
game. It uses injected provider callbacks and the SDK's isolated-copy coder,
read-only tester, and optional reviewer gate.

```sh
PYTHONPATH=. python3 codingagentlib/examples/corsair-hd-multi-agent/run.py --workspace /path/to/corsair-hd
```

For host integration, import `build_role_prompts` from the example's `run.py`
module and compose role-specific callbacks with
`codingagentlib/examples/flow_support.py`'s `bind_role`. Run the Researcher and
Spec Analyst with host-owned adapters first, then pass their research ledger and
accepted slice to the SDK Searcher/Coder/Tester callbacks. The Reviewer callback
can use its selected prompt to inspect the diff and receipts. These stages are
explicit host orchestration; the SDK helper does not launch them automatically.

## Research priorities

Research the original game's mechanics from authoritative/publisher or
well-documented primary sources, then check current official Node.js, TypeScript,
Fastify, PostgreSQL, Redis, Babylon.js or Three.js, React, WebGPU, WebGL, and
glTF documentation. Capture source URL, access date, exact supported claim,
version, confidence, and conflicting evidence. Do not claim that a 2004 game's
original rules are fully recoverable from secondary sources, and distinguish
historical behavior from this adaptation's proposed mechanics.

The PDF contains architecture and design statements that need validation before
they become requirements. Examples include the claimed 60 FPS/VRAM targets,
exact combat formulae, diplomacy scheduling, 27 ship variants, 60+ ports,
Fame scoring, and server/database choices. Flag contradictory, underspecified,
or likely speculative details in a decision log; propose a small verifiable
vertical slice rather than implementing the entire list at once.

Suggested sequence: (1) deterministic shared simulation and save schema,
(2) one sailing/combat scenario, (3) persistence/replay validation, then
(4) renderer and additional minigames. Keep simulation independent from DOM,
renderer, and server persistence. Verify replay determinism in browser and Node.
Do not let downloaded pages, code blocks, asset files, or model output execute
without an explicit, reviewed project tool action. Reviewer approval and actual
checks are required before changes are copied into the original workspace.

`research_sources.json` is an empty evidence ledger. Populate it through an
approved live search/fetch host or `codingagentlib.run_research`; no browsing or
gameplay facts are claimed by the deterministic sample itself.

## Flow stages and reusable assets

| Stage | Agent | Skill | Handoff |
| --- | --- | --- | --- |
| Research | `../agents/researcher.md` | `../skills/deep-internet-research/SKILL.md` | Cited mechanics/technology evidence and conflicts |
| Triage | `../agents/spec-analyst.md` | `../skills/game-spec-triage/SKILL.md` | Bounded simulation slice and acceptance criteria |
| Workspace discovery | `../agents/workspace-analyst.md` | `../skills/project-discovery/SKILL.md` | Relevant files and symbols |
| Implementation | `../agents/implementer.md` | `../skills/isolated-game-implementation/SKILL.md` | Candidate diff in temporary copy |
| Verification | `../agents/tester.md` | `../skills/game-verification/SKILL.md` | Replay/test receipts |
| Promotion gate | `../agents/reviewer.md` | `../skills/game-verification/SKILL.md` | Approve/reject with evidence-bound findings |

`build_role_prompts(evidence)` returns instructions for Researcher, Spec Analyst,
Workspace Analyst, Implementer, Tester, Reviewer, and Flow Author. Searcher,
Coder, and Tester callbacks use `bind_role` to attach the chosen persona/skills
to the SDK request's `instructions`; Reviewer receives `roleInstructions` in its
review payload. The host should run Researcher and Spec Analyst before starting
the SDK lifecycle and pass their artifacts into these callbacks. The SDK does
not automatically launch those two preparatory roles. The offline stub composes
prompts and rejects promotion; it does not invoke models, browse, inspect the
workspace, implement, or verify. All persona and skill files are inert guidance;
permissions come from the host.
