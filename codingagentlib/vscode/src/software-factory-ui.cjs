'use strict';

const RUN_STAGES = Object.freeze([
  { label: 'Validate spec, policy and execution readiness', description: 'Read-only input checks plus a Bubblewrap and executable preflight; does not run policy checks.', value: 'validate' },
  { label: 'Authorize a reviewed task plan', description: 'Pins the selected spec, policy, requirement map, task graph and clean origin base SHA.', value: 'authorize' },
  { label: 'Prepare authorized worktrees', value: 'prepare' },
  { label: 'Run authorized task DAG', description: 'Sequential built-in task execution under the pinned elapsed-time and model-call budgets.', value: 'run' },
  { label: 'Integrate completed task commits', value: 'integrate' },
  { label: 'Verify integrated candidate', value: 'verify' },
  { label: 'Independent candidate review', value: 'review' },
  { label: 'Publish draft GitHub PR', value: 'publish-run' },
  { label: 'Inspect saved run evidence', value: 'inspect' },
  { label: 'Reconcile uncertain PR publication', value: 'reconcile-publication' },
]);

function workflowChoices(sharedBoard) {
  return [
    { label: 'Plan from a human specification', description: 'Three tool-free planning rounds; writes an inert plan file only.', value: 'plan' },
    { label: 'Import reviewed plan as task drafts', description: 'Validates the pinned plan and adds drafts only; does not authorize or start them.', value: 'import' },
    sharedBoard
      ? { label: 'Validate factory inputs', description: 'Read-only spec, policy and execution-readiness checks. Shared-board execution is not yet qualified.', value: 'validate' }
      : { label: 'Continue a run-level pipeline', description: 'Authorize, prepare, run, integrate, verify, review and publish on a local Multiplexer board.', value: 'pipeline' },
  ];
}

function runStageChoices(sharedBoard) {
  return sharedBoard ? RUN_STAGES.filter(stage => stage.value === 'validate') : RUN_STAGES;
}

module.exports = { workflowChoices, runStageChoices };
