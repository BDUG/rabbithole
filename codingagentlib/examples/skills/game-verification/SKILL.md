---
name: game-verification
description: Verify deterministic game logic, replay contracts, browser behavior, and performance claims with explicit evidence.
---

# Game verification

## Inputs
- Current candidate source tree and accepted acceptance criteria.
- Project-declared test/build commands and available browser/performance tools.

## Procedure
1. Map each criterion to a direct test, build check, replay check, or observable
   browser flow.
2. For simulation changes, check seeded determinism, action validation,
   state-transition invariants, boundary cases, and replayed final state.
3. For UI/renderer changes, run the available build and browser smoke flow; note
   browser/GPU/environment limitations.
4. Measure performance only with named hardware, browser, scene, settings, and
   repeatable method. A requested FPS target is not an observed result.
5. Record exact commands, exit codes, test counts, skipped checks, and failures.
6. Re-run affected checks after the final source change; stale receipts do not
   verify newer code.

## Outputs
Criterion-by-criterion result table, raw command evidence, failures, unavailable
checks, environment details, and residual risk. Never label an unrun check green.

## Safety and limits
Do not edit implementation files while verifying. Do not execute imported files
or assets without explicit authorization and normal project safeguards. Report
clearly when no browser/GPU harness is available.
