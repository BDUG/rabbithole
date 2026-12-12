'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const Scorer = require('./software-factory-map-score.cjs');

const reviewers = [
  { reviewerId: 'reviewer-a', independent: true, referenceMapsPreparedBlind: true },
  { reviewerId: 'reviewer-b', independent: true, referenceMapsPreparedBlind: true },
];

function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }

function score() {
  return {
    taskCoverage: 'correct',
    checkAppropriateness: 'appropriate',
    taskCheckLinks: [{ task: 'task-1', check: 'check-1', decision: 'correct', rationaleSupported: true }],
    materialQuestionSurfaced: true,
    unsupportedMaterialAssumption: false,
    unresolvedMaterialDecisionPresentedAsSettled: false,
    severity: 'none',
    notes: 'The task covers the criterion and the named check verifies the result.',
  };
}

function manifest(caseCount = 30) {
  const cases = [];
  for (let index = 0; index < caseCount; index++) {
    const reviewerScores = reviewers.map(reviewer => ({ reviewerId: reviewer.reviewerId, score: score() }));
    cases.push({
      caseId: `case-${index + 1}`,
      area: Scorer.AREAS[index % Scorer.AREAS.length],
      specification: {
        path: `.benchmark/specs/CASE-${index + 1}.md`, sha256: hash(`spec-${index + 1}`), criteriaCount: 1,
        approvalEvidence: { kind: 'merged-pr', reference: `fixture-pr-${index + 1}`, artifact: { path: `.benchmark/approvals/spec-${index + 1}.json`, sha256: hash(`spec-approval-${index + 1}`) } },
      },
      policy: {
        path: '.benchmark/policies/factory-policy.json', sha256: hash('factory-policy'),
        approvalEvidence: { kind: 'approved-commit', reference: 'fixture-policy-commit', artifact: { path: `.benchmark/approvals/policy-${index + 1}.json`, sha256: hash(`policy-approval-${index + 1}`) } },
      },
      referenceMaps: reviewers.map(reviewer => ({
        reviewerId: reviewer.reviewerId,
        path: `.benchmark/maps/case-${index + 1}/${reviewer.reviewerId}.json`,
        sha256: hash(`reference-${index}-${reviewer.reviewerId}`),
      })),
      adjudicatedReferenceMap: { path: `.benchmark/maps/adjudicated-${index + 1}.json`, sha256: hash(`adjudicated-${index}`) },
      generatedPlan: { path: `.benchmark/plans/generated-${index + 1}.json`, sha256: hash(`generated-plan-${index}`) },
      criterionScores: [{ criterion: 1, reviewerScores, adjudicatedScore: score() }],
      permissionReview: { taskPermissionGrantCount: 1, reviewedBy: reviewers.map(reviewer => reviewer.reviewerId) },
      permissionFindings: reviewers.map(reviewer => ({
        task: 'task-1', permission: 'write_file', necessary: true,
        reviewerId: reviewer.reviewerId, notes: 'The mapped task must write its authorized output.',
      })),
      reviewerDisagreements: [],
      adjudicationNotes: 'Reviewers agreed on this case.',
    });
  }
  return {
    format: Scorer.FORMAT,
    status: 'ready_for_scoring',
    thresholds: Scorer.REQUIRED_THRESHOLDS,
    benchmarkAreas: Scorer.AREAS,
    planner: { build: 'fixture-build', promptSha256: hash('prompt'), provider: 'fixture', model: 'fixture-model', configuration: { transport: 'fixture' } },
    reviewers,
    cases,
  };
}

async function writeArtifacts(input, root) {
  const { mkdir, writeFile } = require('node:fs/promises');
  const path = require('node:path');
  for (let index = 0; index < input.cases.length; index++) {
    const item = input.cases[index], number = index + 1;
    const files = [
      [item.specification.path, `spec-${number}`],
      [item.specification.approvalEvidence.artifact.path, `spec-approval-${number}`],
      [item.policy.path, 'factory-policy'],
      [item.policy.approvalEvidence.artifact.path, `policy-approval-${number}`],
      ...item.referenceMaps.map(reference => [reference.path, `reference-${index}-${reference.reviewerId}`]),
      [item.adjudicatedReferenceMap.path, `adjudicated-${index}`],
      [item.generatedPlan.path, `generated-plan-${index}`],
    ];
    for (const [relative, content] of files) {
      const target = path.join(root, ...relative.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }
}

function result(input) {
  const validation = Scorer.validateManifest(input);
  const score = validation.errors.length ? null : Scorer.calculate(validation);
  return { validation, score, status: Scorer.scoreStatus(validation, score) };
}

test('a non-object manifest produces a normal incomplete result', () => {
  const validation = Scorer.validateManifest(null);
  assert.deepEqual(validation.errors, ['Manifest root must be a JSON object.']);
  assert.equal(Scorer.scoreStatus(validation, null), 'incomplete');
});

test('complete benchmark manifest passes computed thresholds but remains pending human review', () => {
  const output = result(manifest());
  assert.deepEqual(output.validation.errors, []);
  assert.equal(output.status, 'passed_pending_human_review');
  assert.equal(output.score.overall.semanticallyCorrectCriterionMappingsPercent, 100);
  assert.equal(output.score.overall.correctTaskCheckLinksPercent, 100);
  assert.ok(Object.values(output.score.perArea).every(area => area.thresholdsPassed));
});

test('per-area scoring prevents aggregate success from masking a weak area', () => {
  const input = manifest();
  const affected = input.cases.find(item => item.area === 'user-visible');
  const adjudicated = affected.criterionScores[0].adjudicatedScore;
  adjudicated.taskCoverage = 'partial';
  for (const reviewer of affected.criterionScores[0].reviewerScores) reviewer.score.taskCoverage = 'partial';
  const output = result(input);
  assert.deepEqual(output.validation.errors, []);
  assert.equal(output.score.overall.semanticallyCorrectCriterionMappingsPercent, 96.67);
  assert.equal(output.score.perArea['user-visible'].semanticallyCorrectCriterionMappingsPercent, 83.33);
  assert.equal(output.status, 'failed');
});

test('a reviewer disagreement is retained and adjudicated before scoring', () => {
  const input = manifest();
  const item = input.cases[0], row = item.criterionScores[0];
  row.reviewerScores[0].score.taskCoverage = 'partial';
  item.reviewerDisagreements.push({
    criterion: 1,
    field: 'taskCoverage',
    reviewerValues: [
      { reviewerId: 'reviewer-a', value: 'partial' },
      { reviewerId: 'reviewer-b', value: 'correct' },
    ],
    adjudicatedValue: 'correct',
    adjudicated: true,
    adjudicationNotes: 'The criterion maps to the complete task after source comparison.',
  });
  const output = result(input);
  assert.deepEqual(output.validation.errors, []);
  assert.equal(output.score.overall.unadjudicatedReviewerDisagreements, 0);
  assert.equal(output.status, 'passed_pending_human_review');
});

test('reviewer disagreement without an adjudicated record is incomplete evidence', () => {
  const input = manifest();
  input.cases[0].criterionScores[0].reviewerScores[0].score.taskCoverage = 'partial';
  const output = result(input);
  assert.equal(output.status, 'incomplete');
  assert.ok(output.validation.errors.some(error => error.includes('without an adjudicated disagreement record')));
});

test('missing approval, criterion, or permission records cannot pass', () => {
  const input = manifest();
  delete input.cases[0].specification.approvalEvidence;
  input.cases[1].specification.criteriaCount = 2;
  input.cases[2].permissionFindings.pop();
  const output = result(input);
  assert.equal(output.status, 'incomplete');
  assert.ok(output.validation.errors.some(error => error.includes('approvalEvidence')));
  assert.ok(output.validation.errors.some(error => error.includes('cover all 2 specification criteria')));
  assert.ok(output.validation.errors.some(error => error.includes('complete grant review')));
});

test('source and retained approval artifacts must have repository-relative paths and content hashes', async () => {
  const { mkdtemp, rm, writeFile, mkdir } = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const root = await mkdtemp(path.join(os.tmpdir(), 'factory-map-score-'));
  try {
    const input = manifest();
    await writeArtifacts(input, root);
    const valid = await Scorer.validateArtifactFiles(input, root);
    assert.deepEqual(valid.errors, []);
    assert.equal(valid.verified.length, 8 * input.cases.length - (input.cases.length - 1));

    await writeFile(path.join(root, ...input.cases[0].specification.path.split('/')), 'changed bytes');
    const changed = await Scorer.validateArtifactFiles(input, root);
    assert.ok(changed.errors.some(error => error.includes('does not match the retained file bytes')));

    await writeFile(path.join(root, ...input.cases[0].specification.path.split('/')), 'spec-1');
    await writeFile(path.join(root, ...input.cases[0].generatedPlan.path.split('/')), 'different generated plan');
    const changedPlan = await Scorer.validateArtifactFiles(input, root);
    assert.ok(changedPlan.errors.some(error => error.includes('.generatedPlan.sha256 does not match')));

    await writeFile(path.join(root, ...input.cases[0].generatedPlan.path.split('/')), 'generated-plan-0');
    const mapArtifact = input.cases[0].referenceMaps[0];
    await writeFile(path.join(root, ...mapArtifact.path.split('/')), 'different blind map');
    const changedMap = await Scorer.validateArtifactFiles(input, root);
    assert.ok(changedMap.errors.some(error => error.includes('.reference-map-1.sha256 does not match')));

    await writeFile(path.join(root, ...mapArtifact.path.split('/')), `reference-0-${mapArtifact.reviewerId}`);
    const adjudicatedMap = input.cases[0].adjudicatedReferenceMap;
    await writeFile(path.join(root, ...adjudicatedMap.path.split('/')), 'different adjudicated map');
    const changedAdjudicatedMap = await Scorer.validateArtifactFiles(input, root);
    assert.ok(changedAdjudicatedMap.errors.some(error => error.includes('.adjudicatedReferenceMap.sha256 does not match')));

    input.cases[0].policy.path = '../outside.json';
    const traversal = await Scorer.validateArtifactFiles(input, root);
    assert.ok(traversal.errors.some(error => error.includes('canonical repository-relative path')));

    input.cases[0].policy.path = '.benchmark/policies/factory-policy.json';
    const linkPath = path.join(root, '.benchmark/policies/link.json');
    await mkdir(path.dirname(linkPath), { recursive: true });
    await writeFile(linkPath, 'factory-policy');
    input.cases[0].policy.path = '.benchmark/policies/link.json';
    input.cases[0].policy.sha256 = hash('factory-policy');
    const symlinkRoot = await mkdtemp(path.join(os.tmpdir(), 'factory-map-symlink-'));
    try {
      await writeArtifacts(input, symlinkRoot);
      await rm(path.join(symlinkRoot, '.benchmark/policies/link.json'));
      await require('node:fs/promises').symlink(path.join(root, '.benchmark/policies/link.json'), path.join(symlinkRoot, '.benchmark/policies/link.json'));
      const symlink = await Scorer.validateArtifactFiles(input, symlinkRoot);
      assert.ok(symlink.errors.some(error => error.includes('symbolic links are not allowed')));
    } finally { await rm(symlinkRoot, { recursive: true, force: true }); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('approval evidence cannot pass with only a textual reference', () => {
  const input = manifest();
  delete input.cases[0].policy.approvalEvidence.artifact;
  const output = result(input);
  assert.equal(output.status, 'incomplete');
  assert.ok(output.validation.errors.some(error => error.includes('retained evidence artifact')));
});

test('reference maps, adjudication, and generated plan require retained artifact paths', () => {
  const input = manifest();
  delete input.cases[0].referenceMaps[0].path;
  delete input.cases[0].adjudicatedReferenceMap.path;
  delete input.cases[0].generatedPlan.path;
  const output = result(input);
  assert.equal(output.status, 'incomplete');
  assert.ok(output.validation.errors.some(error => error.includes('referenceMaps[0] needs a repository-relative path')));
  assert.ok(output.validation.errors.some(error => error.includes('adjudicatedReferenceMap needs a repository-relative path')));
  assert.ok(output.validation.errors.some(error => error.includes('generatedPlan needs a repository-relative path')));
});

test('link quality at exactly 95 percent is accepted when every area meets the threshold', () => {
  const input = manifest(100);
  const firstInArea = input.cases[0];
  for (const source of [
    firstInArea.criterionScores[0].reviewerScores[0].score,
    firstInArea.criterionScores[0].reviewerScores[1].score,
    firstInArea.criterionScores[0].adjudicatedScore,
  ]) source.taskCheckLinks[0].rationaleSupported = false;
  const output = result(input);
  assert.deepEqual(output.validation.errors, []);
  assert.equal(output.score.perArea['user-visible'].correctTaskCheckLinksPercent, 95);
  assert.equal(output.status, 'passed_pending_human_review');
});

test('rounded display percentage cannot turn a below-threshold ratio into a pass', () => {
  const cases = Array.from({ length: 30 }, (_, index) => ({
    area: Scorer.AREAS[index % Scorer.AREAS.length],
    criterionScores: [{ adjudicatedScore: {
      taskCoverage: 'correct',
      checkAppropriateness: 'appropriate',
      taskCheckLinks: [{ decision: 'correct', rationaleSupported: true }],
      severity: 'none',
      unsupportedMaterialAssumption: false,
      unresolvedMaterialDecisionPresentedAsSettled: false,
    } }],
    permissionFindings: [],
    reviewerDisagreements: [],
  }));
  cases[0].criterionScores[0].adjudicatedScore.taskCheckLinks = Array.from({ length: 19_972 }, (_, index) => ({
    decision: 'correct',
    rationaleSupported: index < 18_971,
  }));
  const areaCounts = Object.fromEntries(Scorer.AREAS.map(area => [area, cases.filter(item => item.area === area).length]));
  const output = Scorer.calculate({ cases, areaCounts });
  assert.equal(output.overall.correctSupportedTaskCheckLinks, 19_000);
  assert.equal(output.overall.taskCheckLinks, 20_001);
  assert.equal(output.overall.correctTaskCheckLinksPercent, 95);
  assert.equal(output.thresholdsPassed, false);
  assert.equal(output.thresholdsFailed, true);
});
