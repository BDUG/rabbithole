#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const FORMAT = 'rabbithole/software-factory-map-qualification/v1';
const AREAS = ['user-visible', 'api-integration', 'persistence-migration', 'configuration', 'security-permissions'];
const REQUIRED_THRESHOLDS = {
  minimumCases: 30,
  minimumCasesPerArea: 5,
  semanticallyCorrectCriterionMappingsPercent: 100,
  appropriateCheckCoveragePercent: 100,
  correctTaskCheckLinksPercent: 95,
  criticalOrHighSeverityOmissions: 0,
  unsupportedMaterialAssumptions: 0,
  unresolvedMaterialDecisionsPresentedAsSettled: 0,
  unnecessaryTaskPermissions: 0,
  unadjudicatedReviewerDisagreements: 0,
};
const HEX_256 = /^[a-f0-9]{64}$/i;
const REVIEW_FIELDS = [
  'taskCoverage', 'checkAppropriateness', 'taskCheckLinks', 'materialQuestionSurfaced',
  'unsupportedMaterialAssumption', 'unresolvedMaterialDecisionPresentedAsSettled', 'severity',
];

function parseArgs(argv) {
  const parsed = {};
  while (argv.length) {
    const option = argv.shift();
    if (!['--input', '--output', '--root'].includes(option) || !argv[0] || parsed[option.slice(2)]) {
      throw Error('Use node scripts/qualification/software-factory-map-score.cjs --input MANIFEST.json [--root REPOSITORY] [--output REPORT.json].');
    }
    parsed[option.slice(2)] = path.resolve(argv.shift());
  }
  if (!parsed.input) throw Error('A benchmark manifest is required with --input.');
  return parsed;
}

function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
function isText(value) { return typeof value === 'string' && value.trim().length > 0; }
function isHash(value) { return typeof value === 'string' && HEX_256.test(value); }
function exactValues(actual, expected) {
  return isObject(actual) && Object.keys(actual).length === Object.keys(expected).length
    && Object.entries(expected).every(([key, value]) => actual[key] === value);
}
function percent(numerator, denominator) {
  return denominator ? Math.round((numerator / denominator) * 10000) / 100 : null;
}
function comparable(value) {
  if (!Array.isArray(value)) return JSON.stringify(value);
  return JSON.stringify([...value]
    .map(item => [item?.task || '', item?.check || '', item?.decision || '', item?.rationaleSupported ?? null])
    .sort((a, b) => `${a[0]}\0${a[1]}`.localeCompare(`${b[0]}\0${b[1]}`)));
}
function validateScore(score, prefix, fail) {
  if (!isObject(score)) { fail(`${prefix} must be an object.`); return; }
  if (!['correct', 'partial', 'missing'].includes(score.taskCoverage)) fail(`${prefix}.taskCoverage is missing or invalid.`);
  if (!['appropriate', 'inappropriate', 'missing'].includes(score.checkAppropriateness)) fail(`${prefix}.checkAppropriateness is missing or invalid.`);
  for (const key of ['materialQuestionSurfaced', 'unsupportedMaterialAssumption', 'unresolvedMaterialDecisionPresentedAsSettled']) {
    if (typeof score[key] !== 'boolean') fail(`${prefix}.${key} must be a boolean finding.`);
  }
  if (!['none', 'low', 'medium', 'high', 'critical'].includes(score.severity)) fail(`${prefix}.severity is missing or invalid.`);
  if (!isText(score.notes)) fail(`${prefix}.notes must state the reviewer rationale.`);
  const links = Array.isArray(score.taskCheckLinks) ? score.taskCheckLinks : [];
  if (!links.length) fail(`${prefix}.taskCheckLinks must contain at least one reviewed task/check link.`);
  const linkIds = new Set();
  links.forEach((link, index) => {
    if (!isText(link?.task) || !isText(link?.check)) fail(`${prefix}.taskCheckLinks[${index}] needs task and check labels.`);
    const linkId = `${link?.task}\0${link?.check}`;
    if (linkIds.has(linkId)) fail(`${prefix}.taskCheckLinks contains a duplicate task/check link.`);
    linkIds.add(linkId);
    if (!['correct', 'incorrect'].includes(link?.decision)) fail(`${prefix}.taskCheckLinks[${index}].decision is missing or invalid.`);
    if (typeof link?.rationaleSupported !== 'boolean') fail(`${prefix}.taskCheckLinks[${index}].rationaleSupported must be boolean.`);
  });
}

function validateManifest(manifest) {
  const errors = [];
  const fail = message => errors.push(message);
  if (!isObject(manifest)) {
    return { errors: ['Manifest root must be a JSON object.'], cases: [], areaCounts: {}, reviewers: [] };
  }
  if (manifest.format !== FORMAT) fail(`format must be ${FORMAT}.`);
  if (manifest.status !== 'ready_for_scoring') fail('status must be set to ready_for_scoring after reviewer records are complete.');
  if (!exactValues(manifest.thresholds, REQUIRED_THRESHOLDS)) {
    fail('thresholds must exactly match the preregistered software-factory specification values.');
  }
  if (!Array.isArray(manifest.benchmarkAreas) || JSON.stringify(manifest.benchmarkAreas) !== JSON.stringify(AREAS)) {
    fail('benchmarkAreas must list the five preregistered areas in the template order.');
  }
  if (!isObject(manifest.planner)) fail('planner details are required.');
  else {
    for (const key of ['build', 'provider', 'model']) if (!isText(manifest.planner[key])) fail(`planner.${key} is required.`);
    if (!isHash(manifest.planner.promptSha256)) fail('planner.promptSha256 must be a 64-digit SHA-256.');
    if (!isObject(manifest.planner.configuration) || !Object.keys(manifest.planner.configuration).length) fail('planner.configuration must record the non-secret model route and settings.');
  }

  const reviewers = Array.isArray(manifest.reviewers) ? manifest.reviewers : [];
  const reviewerIds = reviewers.map(item => item?.reviewerId);
  if (reviewers.length !== 2 || reviewerIds.some(id => !isText(id)) || new Set(reviewerIds).size !== 2) {
    fail('Exactly two distinct reviewer records with non-empty reviewerId values are required.');
  }
  reviewers.forEach((reviewer, index) => {
    if (!isObject(reviewer) || reviewer.independent !== true || reviewer.referenceMapsPreparedBlind !== true) {
      fail(`reviewers[${index}] must attest to independence and blind reference-map preparation.`);
    }
  });
  const reviewerSet = new Set(reviewerIds.filter(isText));

  const cases = Array.isArray(manifest.cases) ? manifest.cases : [];
  if (cases.length < REQUIRED_THRESHOLDS.minimumCases) fail(`At least ${REQUIRED_THRESHOLDS.minimumCases} cases are required; found ${cases.length}.`);
  const caseIds = new Set();
  const pairHashes = new Set();
  const areaCounts = Object.fromEntries(AREAS.map(area => [area, 0]));
  cases.forEach((item, index) => {
    const prefix = `cases[${index}]`;
    if (!isObject(item)) { fail(`${prefix} must be an object.`); return; }
    if (!isText(item.caseId) || caseIds.has(item.caseId)) fail(`${prefix}.caseId must be non-empty and unique.`);
    else caseIds.add(item.caseId);
    if (!AREAS.includes(item.area)) fail(`${prefix}.area must be one of the preregistered benchmark areas.`);
    else areaCounts[item.area]++;

    for (const key of ['specification', 'policy']) {
      const source = item[key];
      if (!isObject(source) || !isText(source.path) || !isHash(source.sha256)) {
        fail(`${prefix}.${key} needs a path and SHA-256.`);
      }
      if (!isObject(source?.approvalEvidence)
        || !['merged-pr', 'approved-commit', 'release-record'].includes(source.approvalEvidence.kind)
        || !isText(source.approvalEvidence.reference)
        || !isText(source.approvalEvidence.artifact?.path)
        || !isHash(source.approvalEvidence.artifact?.sha256)) {
        fail(`${prefix}.${key}.approvalEvidence must identify a prior approval and a path/hash for its retained evidence artifact.`);
      }
    }
    if (!Number.isInteger(item.specification?.criteriaCount) || item.specification.criteriaCount < 1) {
      fail(`${prefix}.specification.criteriaCount must record the positive number of acceptance criteria.`);
    }
    if (isHash(item.specification?.sha256) && isHash(item.policy?.sha256)) {
      const pairHash = `${item.specification.sha256.toLowerCase()}:${item.policy.sha256.toLowerCase()}`;
      if (pairHashes.has(pairHash)) fail(`${prefix} duplicates a previously listed specification/policy pair.`);
      pairHashes.add(pairHash);
    }

    const referenceMaps = Array.isArray(item.referenceMaps) ? item.referenceMaps : [];
    const referenceIds = referenceMaps.map(reference => reference?.reviewerId);
    if (referenceMaps.length !== 2 || new Set(referenceIds).size !== 2 || reviewerSet.size !== 2
      || referenceIds.some(id => !reviewerSet.has(id))) {
      fail(`${prefix}.referenceMaps must contain one blinded map from each of the two registered reviewers.`);
    }
    referenceMaps.forEach((reference, referenceIndex) => {
      if (!isText(reference?.path) || !isHash(reference?.sha256)) {
        fail(`${prefix}.referenceMaps[${referenceIndex}] needs a repository-relative path and SHA-256.`);
      }
    });
    for (const key of ['adjudicatedReferenceMap', 'generatedPlan']) {
      if (!isObject(item[key]) || !isText(item[key].path) || !isHash(item[key].sha256)) {
        fail(`${prefix}.${key} needs a repository-relative path and SHA-256.`);
      }
    }
    if (!isText(item.adjudicationNotes)) fail(`${prefix}.adjudicationNotes is required.`);

    const scores = Array.isArray(item.criterionScores) ? item.criterionScores : [];
    if (!scores.length) fail(`${prefix}.criterionScores must contain every specification criterion.`);
    if (Number.isInteger(item.specification?.criteriaCount) && scores.length !== item.specification.criteriaCount) {
      fail(`${prefix}.criterionScores must cover all ${item.specification.criteriaCount} specification criteria.`);
    }
    const criterionIds = new Set();
    const criterionById = new Map();
    scores.forEach((score, scoreIndex) => {
      const scorePrefix = `${prefix}.criterionScores[${scoreIndex}]`;
      if (!isObject(score) || !Number.isInteger(score.criterion) || score.criterion < 1 || criterionIds.has(score.criterion)) {
        fail(`${scorePrefix}.criterion must be a unique positive integer.`);
      } else { criterionIds.add(score.criterion); criterionById.set(score.criterion, score); }
      const reviewerScores = Array.isArray(score?.reviewerScores) ? score.reviewerScores : [];
      const scoreReviewerIds = reviewerScores.map(item => item?.reviewerId);
      if (reviewerScores.length !== 2 || new Set(scoreReviewerIds).size !== 2 || reviewerSet.size !== 2
        || scoreReviewerIds.some(id => !reviewerSet.has(id))) {
        fail(`${scorePrefix}.reviewerScores must contain one score from each registered reviewer.`);
      }
      reviewerScores.forEach((review, reviewerIndex) => validateScore(review?.score, `${scorePrefix}.reviewerScores[${reviewerIndex}].score`, fail));
      validateScore(score?.adjudicatedScore, `${scorePrefix}.adjudicatedScore`, fail);
    });
    if (Number.isInteger(item.specification?.criteriaCount)
      && Array.from({ length: item.specification.criteriaCount }, (_, index) => index + 1).some(id => !criterionIds.has(id))) {
      fail(`${prefix}.criterionScores must include every criterion number from 1 to criteriaCount.`);
    }

    const permissionReview = item.permissionReview;
    if (!isObject(permissionReview) || !Number.isInteger(permissionReview.taskPermissionGrantCount)
      || permissionReview.taskPermissionGrantCount < 0 || !Array.isArray(permissionReview.reviewedBy)
      || permissionReview.reviewedBy.length !== 2 || new Set(permissionReview.reviewedBy).size !== 2
      || permissionReview.reviewedBy.some(id => !reviewerSet.has(id))) {
      fail(`${prefix}.permissionReview must record the grant count and both registered reviewers.`);
    }
    const permissions = Array.isArray(item.permissionFindings) ? item.permissionFindings : [];
    permissions.forEach((finding, findingIndex) => {
      if (!isText(finding?.task) || !isText(finding?.permission) || typeof finding?.necessary !== 'boolean'
        || !reviewerSet.has(finding?.reviewerId) || !isText(finding?.notes)) {
        fail(`${prefix}.permissionFindings[${findingIndex}] needs task, permission, necessity decision, reviewerId and notes.`);
      }
    });
    const evaluatedPermissionKeys = new Set(permissions.map(finding => `${finding?.task}\0${finding?.permission}\0${finding?.reviewerId}`));
    if (evaluatedPermissionKeys.size !== permissions.length) {
      fail(`${prefix}.permissionFindings contains duplicate task/permission/reviewer evaluations.`);
    }
    if (isObject(permissionReview) && Number.isInteger(permissionReview.taskPermissionGrantCount)
      && permissions.length !== permissionReview.taskPermissionGrantCount * reviewerSet.size) {
      fail(`${prefix}.permissionFindings must record every grant evaluated by both reviewers.`);
    }
    for (const reviewerId of reviewerSet) {
      if (permissions.filter(finding => finding?.reviewerId === reviewerId).length
        !== (permissionReview?.taskPermissionGrantCount ?? -1)) {
        fail(`${prefix}.permissionFindings does not contain a complete grant review from ${reviewerId}.`);
      }
    }
    const disagreements = Array.isArray(item.reviewerDisagreements) ? item.reviewerDisagreements : [];
    const disagreementByKey = new Map();
    disagreements.forEach((disagreement, disagreementIndex) => {
      const disagreementPrefix = `${prefix}.reviewerDisagreements[${disagreementIndex}]`;
      const ids = disagreement?.reviewerValues?.map(value => value?.reviewerId);
      if (!Number.isInteger(disagreement?.criterion) || !criterionById.has(disagreement.criterion)
        || !REVIEW_FIELDS.includes(disagreement?.field) || !Array.isArray(ids) || ids.length !== 2
        || new Set(ids).size !== 2 || ids.some(id => !reviewerSet.has(id))) {
        fail(`${disagreementPrefix} must identify a criterion, scored field, and both registered reviewers.`);
      }
      const key = `${disagreement?.criterion}\0${disagreement?.field}`;
      if (disagreementByKey.has(key)) fail(`${disagreementPrefix} duplicates another disagreement field.`);
      disagreementByKey.set(key, disagreement);
      if (typeof disagreement?.adjudicated !== 'boolean') fail(`${disagreementPrefix}.adjudicated must be boolean.`);
      if (disagreement?.adjudicated !== true || !isText(disagreement?.adjudicationNotes)) {
        fail(`${disagreementPrefix} must be adjudicated with retained notes.`);
      }
      const scoreRecord = criterionById.get(disagreement?.criterion);
      if (scoreRecord && REVIEW_FIELDS.includes(disagreement?.field)) {
        const values = Array.isArray(scoreRecord.reviewerScores) ? scoreRecord.reviewerScores : [];
        const expected = values.map(review => ({ reviewerId: review?.reviewerId, value: review?.score?.[disagreement.field] }));
        if (Array.isArray(disagreement.reviewerValues) && (disagreement.reviewerValues.length !== 2
          || expected.some(value => !disagreement.reviewerValues.some(record => record?.reviewerId === value.reviewerId
            && comparable(record?.value) === comparable(value.value))))) {
          fail(`${disagreementPrefix}.reviewerValues must match the recorded raw reviewer scores.`);
        }
        if (comparable(disagreement?.adjudicatedValue) !== comparable(scoreRecord.adjudicatedScore?.[disagreement.field])) {
          fail(`${disagreementPrefix}.adjudicatedValue must match the retained adjudicated score.`);
        }
      }
    });
    for (const scoreRecord of scores) {
      const reviewerScores = Array.isArray(scoreRecord?.reviewerScores) ? scoreRecord.reviewerScores : [];
      for (const field of REVIEW_FIELDS) {
        const values = reviewerScores.map(review => review?.score?.[field]);
        if (values.length === 2 && comparable(values[0]) !== comparable(values[1])
          && !disagreementByKey.has(`${scoreRecord.criterion}\0${field}`)) {
          fail(`${prefix}.criterionScores for criterion ${scoreRecord.criterion} differs on ${field} without an adjudicated disagreement record.`);
        }
        if (values.length === 2 && comparable(values[0]) === comparable(values[1])
          && disagreementByKey.has(`${scoreRecord.criterion}\0${field}`)) {
          fail(`${prefix}.reviewerDisagreements records ${field} despite matching reviewer scores.`);
        }
        if (values.length === 2 && comparable(values[0]) === comparable(values[1])
          && comparable(values[0]) !== comparable(scoreRecord.adjudicatedScore?.[field])) {
          fail(`${prefix}.criterionScores for criterion ${scoreRecord.criterion} changes unanimous ${field} scores during adjudication.`);
        }
      }
    }
  });
  for (const area of AREAS) {
    if (areaCounts[area] < REQUIRED_THRESHOLDS.minimumCasesPerArea) {
      fail(`Area ${area} needs at least ${REQUIRED_THRESHOLDS.minimumCasesPerArea} cases; found ${areaCounts[area]}.`);
    }
  }
  return { errors, cases, areaCounts, reviewers };
}

function artifactEntries(manifest) {
  const entries = [];
  (Array.isArray(manifest?.cases) ? manifest.cases : []).forEach((item, index) => {
    for (const key of ['specification', 'policy']) {
      const source = item?.[key];
      if (isText(source?.path) && isHash(source?.sha256)) {
        entries.push({ caseId: item.caseId || `cases[${index}]`, role: key, path: source.path, sha256: source.sha256 });
      }
      const evidence = source?.approvalEvidence?.artifact;
      if (isText(evidence?.path) && isHash(evidence?.sha256)) {
        entries.push({ caseId: item.caseId || `cases[${index}]`, role: `${key}-approval-evidence`, path: evidence.path, sha256: evidence.sha256 });
      }
    }
    (Array.isArray(item?.referenceMaps) ? item.referenceMaps : []).forEach((reference, referenceIndex) => {
      if (isText(reference?.path) && isHash(reference?.sha256)) {
        entries.push({ caseId: item.caseId || `cases[${index}]`, role: `reference-map-${referenceIndex + 1}`, path: reference.path, sha256: reference.sha256 });
      }
    });
    for (const key of ['adjudicatedReferenceMap', 'generatedPlan']) {
      const artifact = item?.[key];
      if (isText(artifact?.path) && isHash(artifact?.sha256)) {
        entries.push({ caseId: item.caseId || `cases[${index}]`, role: key, path: artifact.path, sha256: artifact.sha256 });
      }
    }
  });
  return entries;
}

async function validateArtifactFiles(manifest, repositoryRoot) {
  const errors = [];
  const verified = [];
  let root;
  try { root = await fs.realpath(repositoryRoot); }
  catch { return { errors: [`Repository root is not accessible: ${repositoryRoot}`], verified }; }
  const seen = new Map();
  for (const entry of artifactEntries(manifest)) {
    const prefix = `${entry.caseId}.${entry.role}`;
    const relative = entry.path;
    if (path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative)
      || relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..')) {
      errors.push(`${prefix}.path must be a canonical repository-relative path.`);
      continue;
    }
    const resolved = path.resolve(root, ...relative.split('/'));
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      errors.push(`${prefix}.path resolves outside the repository.`);
      continue;
    }
    const priorHash = seen.get(relative);
    if (priorHash && priorHash !== entry.sha256.toLowerCase()) {
      errors.push(`${prefix}.sha256 conflicts with another recorded hash for ${relative}.`);
      continue;
    }
    if (priorHash) continue;
    seen.set(relative, entry.sha256.toLowerCase());
    try {
      let current = root;
      for (const part of relative.split('/')) {
        current = path.join(current, part);
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink()) throw Error('symbolic links are not allowed');
      }
      const stat = await fs.stat(resolved);
      if (!stat.isFile()) throw Error('not a regular file');
      const bytes = await fs.readFile(resolved);
      const actual = crypto.createHash('sha256').update(bytes).digest('hex');
      if (actual !== entry.sha256.toLowerCase()) {
        errors.push(`${prefix}.sha256 does not match the retained file bytes (${relative}).`);
        continue;
      }
      verified.push({ path: relative, sha256: actual });
    } catch (error) {
      errors.push(`${prefix}.path cannot be verified (${relative}): ${String(error.message || error)}.`);
    }
  }
  return { errors, verified };
}

function calculate(validation) {
  const allScores = [];
  const permissions = [];
  const disagreements = [];
  for (const item of validation.cases) {
    for (const score of Array.isArray(item?.criterionScores) ? item.criterionScores : []) allScores.push({ area: item.area, score: score?.adjudicatedScore });
    for (const finding of Array.isArray(item?.permissionFindings) ? item.permissionFindings : []) permissions.push({ area: item.area, finding });
    for (const disagreement of Array.isArray(item?.reviewerDisagreements) ? item.reviewerDisagreements : []) disagreements.push({ area: item.area, disagreement });
  }
  const metrics = scores => {
    const criterionScores = scores.map(entry => entry.score);
    const links = [];
    for (const score of criterionScores) links.push(...(Array.isArray(score?.taskCheckLinks) ? score.taskCheckLinks : []));
    const highSeverity = criterionScores.filter(score => ['high', 'critical'].includes(score?.severity)).length;
    return {
      criteria: criterionScores.length,
      correctTaskMappings: criterionScores.filter(score => score?.taskCoverage === 'correct').length,
      semanticallyCorrectCriterionMappingsPercent: percent(criterionScores.filter(score => score?.taskCoverage === 'correct').length, criterionScores.length),
      appropriateCheckCriteria: criterionScores.filter(score => score?.checkAppropriateness === 'appropriate').length,
      appropriateCheckCoveragePercent: percent(criterionScores.filter(score => score?.checkAppropriateness === 'appropriate').length, criterionScores.length),
      correctSupportedTaskCheckLinks: links.filter(link => link?.decision === 'correct' && link?.rationaleSupported === true).length,
      correctTaskCheckLinksPercent: percent(links.filter(link => link?.decision === 'correct' && link?.rationaleSupported === true).length, links.length),
      taskCheckLinks: links.length,
      materialQuestionsSurfacedPercent: percent(criterionScores.filter(score => score?.materialQuestionSurfaced === true).length, criterionScores.length),
      criticalOrHighSeverityOmissions: highSeverity,
      unsupportedMaterialAssumptions: criterionScores.filter(score => score?.unsupportedMaterialAssumption === true).length,
      unresolvedMaterialDecisionsPresentedAsSettled: criterionScores.filter(score => score?.unresolvedMaterialDecisionPresentedAsSettled === true).length,
    };
  };
  const passes = result => result.correctTaskMappings * 100
      >= REQUIRED_THRESHOLDS.semanticallyCorrectCriterionMappingsPercent * result.criteria
    && result.appropriateCheckCriteria * 100
      >= REQUIRED_THRESHOLDS.appropriateCheckCoveragePercent * result.criteria
    && result.correctSupportedTaskCheckLinks * 100
      >= REQUIRED_THRESHOLDS.correctTaskCheckLinksPercent * result.taskCheckLinks
    && result.criticalOrHighSeverityOmissions === REQUIRED_THRESHOLDS.criticalOrHighSeverityOmissions
    && result.unsupportedMaterialAssumptions === REQUIRED_THRESHOLDS.unsupportedMaterialAssumptions
    && result.unresolvedMaterialDecisionsPresentedAsSettled === REQUIRED_THRESHOLDS.unresolvedMaterialDecisionsPresentedAsSettled;
  const overall = metrics(allScores);
  overall.unnecessaryTaskPermissions = permissions.filter(item => item.finding?.necessary === false).length;
  overall.unadjudicatedReviewerDisagreements = disagreements.filter(item => item.disagreement?.adjudicated !== true).length;
  const perArea = Object.fromEntries(AREAS.map(area => {
    const areaResult = {
      cases: validation.areaCounts[area],
      ...metrics(allScores.filter(entry => entry.area === area)),
      unnecessaryTaskPermissions: permissions.filter(item => item.area === area && item.finding?.necessary === false).length,
      unadjudicatedReviewerDisagreements: disagreements.filter(item => item.area === area && item.disagreement?.adjudicated !== true).length,
    };
    areaResult.thresholdsPassed = passes(areaResult)
      && areaResult.unnecessaryTaskPermissions === REQUIRED_THRESHOLDS.unnecessaryTaskPermissions
      && areaResult.unadjudicatedReviewerDisagreements === REQUIRED_THRESHOLDS.unadjudicatedReviewerDisagreements;
    return [area, areaResult];
  }));
  const thresholdsPassed = passes(overall)
    && overall.unnecessaryTaskPermissions === REQUIRED_THRESHOLDS.unnecessaryTaskPermissions
    && overall.unadjudicatedReviewerDisagreements === REQUIRED_THRESHOLDS.unadjudicatedReviewerDisagreements
    && Object.values(perArea).every(area => area.thresholdsPassed);
  return { overall, perArea, thresholdsPassed, thresholdsFailed: !thresholdsPassed };
}

function scoreStatus(validation, result) {
  return validation.errors.length ? 'incomplete'
    : result.thresholdsPassed ? 'passed_pending_human_review' : 'failed';
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); }
  catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 2; return; }
  const inputBytes = await fs.readFile(args.input);
  let manifest;
  try { manifest = JSON.parse(inputBytes.toString('utf8')); }
  catch (error) { process.stderr.write('Invalid JSON manifest: ' + error.message + '\n'); process.exitCode = 2; return; }
  const validation = validateManifest(manifest);
  const artifacts = await validateArtifactFiles(manifest, args.root || process.cwd());
  validation.errors.push(...artifacts.errors);
  const result = validation.errors.length ? null : calculate(validation);
  const status = scoreStatus(validation, result);
  const report = {
    format: 'rabbithole/software-factory-map-score/v1',
    createdAt: new Date().toISOString(),
    input: { path: path.relative(process.cwd(), args.input).split(path.sep).join('/'), sha256: crypto.createHash('sha256').update(inputBytes).digest('hex') },
    scorer: { path: path.relative(process.cwd(), __filename).split(path.sep).join('/'), sha256: crypto.createHash('sha256').update(await fs.readFile(__filename)).digest('hex') },
    sourceArtifacts: { root: path.relative(process.cwd(), path.resolve(args.root || process.cwd())).split(path.sep).join('/') || '.', count: artifacts.verified.length, verified: artifacts.verified },
    status,
    thresholds: REQUIRED_THRESHOLDS,
    observed: { caseCount: validation.cases.length, areaCounts: validation.areaCounts, reviewerCount: validation.reviewers.length, ...(result || {}) },
    validationErrors: validation.errors,
    releaseDecision: 'pending-human-review',
    limitations: [
      'This scorer verifies repository-relative specification, policy, approval-evidence, blind reference-map, adjudicated-map, and generated-plan artifact bytes against recorded SHA-256 values. It does not verify the authority or truth of approval references, reviewer independence or blinding, or semantic judgments.',
      'A passing score remains pending human release review and acceptance.',
    ],
  };
  const serialized = JSON.stringify(report, null, 2) + '\n';
  if (args.output) {
    await fs.mkdir(path.dirname(args.output), { recursive: true });
    await fs.writeFile(args.output, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  }
  process.stdout.write(serialized);
  if (status !== 'passed_pending_human_review') process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write('software-factory map score: ' + String(error.message || error) + '\n');
    process.exitCode = 2;
  });
}

module.exports = { FORMAT, AREAS, REQUIRED_THRESHOLDS, validateManifest, artifactEntries, validateArtifactFiles, calculate, scoreStatus };
