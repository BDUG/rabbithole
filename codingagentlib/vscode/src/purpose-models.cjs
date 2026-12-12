'use strict';

const PURPOSES = [
  { id: 'primary', label: 'Primary (Build / Coding)', description: 'Default model for implementation and tool execution turns.' },
  { id: 'planning', label: 'Planning (Plan Mode)', description: 'Model used when running in read-only Plan mode.' },
  { id: 'review', label: 'Parallel Reviewer', description: 'Model used by the isolated parallel reviewer agent.' },
  { id: 'research', label: 'Research & RAG', description: 'Model used for research synthesis and RAG-backed queries.' },
  { id: 'specification', label: 'Specification Generator', description: 'Model used by Create Specification.' },
  { id: 'decision', label: 'Decision Gate / Assist', description: 'Model used for ReAct decision_mode assist or gate checks.' },
  { id: 'judge', label: 'Result Judging Agent', description: 'Model used by the ReAct loop Result Judging Agent to verify completion quality.' },
  { id: 'continuation', label: 'Handoff Continuation', description: 'Model switched to after handoff readiness.' },
  { id: 'detector', label: 'Handoff Readiness Evaluator', description: 'Model used to evaluate handoff readiness.' },
];

function resolvePurposeConfig(baseConfig = {}, purpose = 'primary') {
  const base = baseConfig && typeof baseConfig === 'object' ? baseConfig : {};
  const pm = base.purposeModels && typeof base.purposeModels === 'object' ? base.purposeModels : {};
  let override = pm[purpose] && typeof pm[purpose] === 'object' && (pm[purpose].endpoint || pm[purpose].model)
    ? pm[purpose]
    : null;
  if (!override) {
    if (purpose === 'review' && base.reviewerModel && (base.reviewerModel.endpoint || base.reviewerModel.model)) override = base.reviewerModel;
    else if (purpose === 'decision' && base.decisionModel && (base.decisionModel.endpoint || base.decisionModel.model)) override = base.decisionModel;
    else if (purpose === 'judge' && base.judgeModel && (base.judgeModel.endpoint || base.judgeModel.model)) override = base.judgeModel;
    else if (purpose === 'continuation' && base.handoffContinuation && (base.handoffContinuation.endpoint || base.handoffContinuation.model)) override = base.handoffContinuation;
    else if (purpose === 'detector' && base.handoffDetector && (base.handoffDetector.endpoint || base.handoffDetector.model)) override = base.handoffDetector;
  }
  if (!override) return { ...base, purpose };
  return {
    ...base,
    ...override,
    endpoint: override.endpoint || base.endpoint,
    model: override.model || base.model,
    transport: override.transport || base.transport,
    purpose,
  };
}

function summarizePurposeModels(baseConfig = {}) {
  const out = {};
  for (const p of PURPOSES) {
    const resolved = resolvePurposeConfig(baseConfig, p.id);
    out[p.id] = {
      model: resolved.model || '',
      endpoint: resolved.endpoint || '',
      transport: resolved.transport || 'openai',
      custom: resolved.model !== baseConfig.model || resolved.endpoint !== baseConfig.endpoint,
    };
  }
  return out;
}

module.exports = {
  PURPOSES,
  resolvePurposeConfig,
  summarizePurposeModels,
};
