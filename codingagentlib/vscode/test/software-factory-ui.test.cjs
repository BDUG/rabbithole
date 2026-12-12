'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const FactoryUi = require('../src/software-factory-ui.cjs');

test('shared-board factory menu exposes planning, draft import and read-only validation only', () => {
  const choices = FactoryUi.workflowChoices(true);
  assert.deepEqual(choices.map(choice => choice.value), ['plan', 'import', 'validate']);
  assert.match(choices.at(-1).description, /read-only/i);
  assert.match(choices.at(-1).description, /not yet qualified/i);
  assert.deepEqual(FactoryUi.runStageChoices(true).map(choice => choice.value), ['validate']);
});

test('local-board factory menu retains the full run-level pipeline', () => {
  const choices = FactoryUi.workflowChoices(false);
  assert.deepEqual(choices.map(choice => choice.value), ['plan', 'import', 'pipeline']);
  assert.deepEqual(FactoryUi.runStageChoices(false).map(choice => choice.value), [
    'validate', 'authorize', 'prepare', 'run', 'integrate', 'verify', 'review',
    'publish-run', 'inspect', 'reconcile-publication',
  ]);
});
