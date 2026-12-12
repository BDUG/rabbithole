'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const ReviewerAgent = require('../src/reviewer-agent.cjs');

test('parallel reviewer builds isolated context, parses findings, and formats follow-up draft', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'parallel-reviewer-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'app.js'), 'export const x = 1;\n');

  let capturedPayload = null;
  const review = await ReviewerAgent.runParallelReview({
    workspaceRoot: root,
    session: {
      id: 'sess-123',
      goal: 'Add feature X',
      manifest: {},
      events: [
        { kind: 'assistant', value: { plan: 'Internal planner thought that must not leak' } },
        { kind: 'observation', value: { id: 'c1', tool: 'write_file', ok: true } },
      ],
    },
    changes: [{ path: 'app.js', status: 'added' }],
    diagnostics: { diagnostics: [{ severity: 'warning', path: 'app.js', range: { start: { line: 1 } }, message: 'Unused export' }] },
    callModel: async (payload) => {
      capturedPayload = payload;
      return JSON.stringify({
        verdict: 'approve',
        summary: 'Found a blocking bug in edge case.',
        findings: [{ severity: 'error', path: 'app.js', line: 1, message: 'Missing null guard' }],
      });
    },
  });

  assert.equal(capturedPayload.purpose, 'parallel-review');
  assert.equal(capturedPayload.files[0].path, 'app.js');
  assert.ok(!JSON.stringify(capturedPayload).includes('Internal planner thought'));
  // Invariant: approve verdict with error finding automatically downgrades to revise
  assert.equal(review.verdict, 'revise');
  assert.equal(review.findings.length, 1);

  const draft = ReviewerAgent.formatFindingsDraft(review);
  assert.ok(draft.includes('[ERROR] (app.js:1) Missing null guard'));
});
